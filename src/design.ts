import { existsSync, readFileSync } from "node:fs";
import { Exit } from "./errors";
import { storeDir, type RunState } from "./state";

// 技术方案（.orch/<run>/design.md）：协调者和用户定好以后写，orch design 校验并记下定的是哪一版。
// 没定、定了以后又改过的，会改代码的 worker 起不来；定好的，每个任务要照做的那一节附给它的实现者和评审者。

/** 用户参与技术方案的程度，和级别（plan / auto / bypass）各管各的。只问用户，不进配置。见 references/design.md */
export const DEPTHS = ["deep", "light"] as const;
export type Depth = (typeof DEPTHS)[number];

export function parseDepth(value: string): Depth {
  if (!DEPTHS.includes(value as Depth)) throw new Exit("BAD_ARGS", `--design 只能是 deep（深参与）或 light（浅参与），现在是 ${JSON.stringify(value)}`);
  return value as Depth;
}

export interface DesignState {
  readonly depth: Depth;
  /** 定下来的是哪一版（都是指纹）。没有就是还没定 */
  readonly settled?: { readonly whole: string; readonly direction: string; readonly parts: Readonly<Record<string, string>> };
}

export interface Part {
  readonly id: string;
  /** follow 照着做；small 改动太小，不用方案；open 还没定，先不能起 */
  readonly kind: "follow" | "small" | "open";
  readonly text: string;
}

export interface Design {
  readonly sections: Readonly<Record<string, string>>;
  readonly parts: readonly Part[];
}

const DIRECTION = "方向";
const SHARED = [DIRECTION, "没选的", "用户定的"];
const PARTS = "各任务";
/** orch init 建的空架子 */
export const DESIGN_TEMPLATE = `# 技术方案\n\n${[...SHARED, PARTS].map((s) => `## ${s}\n`).join("\n")}`;

const SMALL = /^不用方案\s*[：:]/;
const OPEN = /^待定\s*[：:]/;
/** 想这么标、又没照约定写的：加粗、列表、冒号写成逗号、写在中间一行。当成方案放行，worker 收到的就是一句「待定」 */
const STRAY = /^[\s>*_+-]*(?:状态\s*[：:]\s*)?[*_]*(待定|不用方案)/m;

function partOf(id: string, text: string): Part {
  return { id, kind: SMALL.test(text) ? "small" : OPEN.test(text) ? "open" : "follow", text };
}

/** 读过这一行以后，在哪种代码块里（开头那串记号）；不在就是空。结尾的记号要一样、不比开头短，后面没有别的字。 */
function fenceAfter(fence: string, line: string): string {
  const [, mark = "", rest = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
  if (!mark) return fence;
  if (fence) return mark[0] === fence[0] && mark.length >= fence.length && rest.trim() === "" ? "" : fence;
  // 一行里开了又关的，不是代码块
  return mark[0] === "`" && rest.includes("`") ? "" : mark;
}

/** 按标题切开。代码块里的 # 是注释，不当标题。 */
export function parseDesign(text: string): Design {
  const sections: { name: string; lines: string[] }[] = [];
  const parts: { id: string; lines: string[] }[] = [];
  let fence = "";
  let into: string[] | undefined;
  for (const line of text.split("\n")) {
    const inside = fence !== "";
    fence = fenceAfter(fence, line);
    const head = inside || fence ? undefined : /^(#{2,3})[ \t]+(.+?)\s*$/.exec(line);
    if (head?.[1] === "##") {
      into = [];
      sections.push({ name: head[2]!, lines: into });
    } else if (head && sections.at(-1)?.name === PARTS) {
      into = [];
      // 标题里 id 后面可以跟任务名，给人看
      parts.push({ id: head[2]!.split(/\s+/)[0]!, lines: into });
    } else into?.push(line);
  }
  const body = (lines: readonly string[]) => lines.join("\n").trim();
  return { sections: Object.fromEntries(sections.map((s) => [s.name, body(s.lines)])), parts: parts.map((p) => partOf(p.id, body(p.lines))) };
}

/** 缺什么一次说全。writers 是计划里会改代码的任务，known 是计划里的全部任务。 */
export function designProblems(d: Design, writers: readonly string[], known: readonly string[]): readonly string[] {
  const ids = d.parts.map((p) => p.id);
  const guided = d.parts.some((p) => p.kind === "follow");
  return [
    ...(guided ? SHARED.filter((s) => !d.sections[s]).map((s) => `「${s}」没有写`) : []),
    ...writers.filter((id) => !ids.includes(id)).map((id) => `「${PARTS}」里没有 ${id}：写它要照做的，或者「不用方案：<为什么>」`),
    ...[...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].map((id) => `「${PARTS}」里 ${id} 写了不止一节，合成一节`),
    ...ids.filter((id) => !known.includes(id)).map((id) => `「${PARTS}」里的 ${id} 不在计划里`),
    ...d.parts.flatMap((p) => { const mark = p.kind === "follow" ? STRAY.exec(p.text)?.[1] : undefined; return mark ? [`「${PARTS}」里的 ${p.id} 有一行写了「${mark}」，但认不出来：整节用「${mark}：<为什么>」开头；本来就是方案内容的，换个说法开头`] : []; }),
    ...d.parts.filter((p) => p.text.replace(SMALL, "").replace(OPEN, "").trim() === "").map((p) => `「${PARTS}」里的 ${p.id} ${p.text === "" ? "是空的" : "没写原因"}`),
  ];
}

const print = (text: string): string => Bun.hash(text).toString(36);

/** 不用方案的都记成一样：换个理由不算变，从有到没有、从没有到有才算 */
const NONE = "none";

export function settledOf(text: string, d: Design): NonNullable<DesignState["settled"]> {
  return { whole: print(text), direction: print(d.sections[DIRECTION] ?? ""), parts: Object.fromEntries(d.parts.map((p) => [p.id, p.kind === "small" ? NONE : print(p.text)])) };
}

export const designPath = (repo: string, run: string): string => `${storeDir(repo, run)}/design.md`;
export function readDesign(repo: string, run: string): string {
  const path = designPath(repo, run);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/** 照这个任务的方案写代码、评代码，现在为什么还不行；行就是空。加这项之前建的账本不拦。 */
export function designHold(s: RunState, task: string): string | undefined {
  if (!s.design) return undefined;
  const text = readDesign(s.repo, s.run);
  const settle = `写好 ${designPath(s.repo, s.run)}（见 references/design.md），运行 orch design ${s.run}`;
  if (s.design.settled?.whole !== print(text)) return `技术方案还没定，或者定了以后又改过：${settle}`;
  const part = parseDesign(text).parts.find((p) => p.id === task);
  if (!part) return `技术方案的「${PARTS}」里没有 ${task}：${settle}`;
  return part.kind === "open" ? `它的技术方案${part.text}` : undefined;
}

/** 这个任务要照着做的那一节。没有方案的、不用方案的返回空。 */
export function partToFollow(s: RunState, task: string): string | undefined {
  if (!s.design) return undefined;
  const part = parseDesign(readDesign(s.repo, s.run)).parts.find((p) => p.id === task);
  return part?.kind === "follow" ? part.text : undefined;
}

/** 和上次定的比，哪些任务要照做的变了：自己那一节变了，或者方向变了。一直不用方案的没有东西要照做，不算。 */
export function changedParts(before: DesignState["settled"], after: NonNullable<DesignState["settled"]>, d: Design): readonly Part[] {
  if (!before) return [];
  const turned = before.direction !== after.direction;
  return d.parts.filter((p) => before.parts[p.id] !== undefined && (before.parts[p.id] !== after.parts[p.id] || (turned && p.kind === "follow")));
}
