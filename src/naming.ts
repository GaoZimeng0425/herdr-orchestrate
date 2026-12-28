import { Exit } from "./errors";

const ROLE_LABELS: Readonly<Record<string, string>> = {
  implementer: "实现",
  fixer: "修复",
  reviewer: "评审",
  explorer: "调研",
  architect: "架构",
};

export function fill(pattern: string, vars: Readonly<Record<string, string | undefined>>): string {
  return pattern.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const v = vars[key];
    if (v === undefined) throw new Exit("BAD_CONFIG", `模板 ${pattern} 里的占位符 ${whole} 没有对应的值`);
    return v;
  });
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

// hc 的规定：终端名最多 32 个字符，活着的终端不能重名
const NAME_MAX = 32;
const ROLE_MAX = 16;
const HASH_LEN = 4;

export interface WorkerId {
  readonly repo: string;
  readonly run: string;
  readonly task: string;
  /** 带轮次，比如 reviewer2 */
  readonly role: string;
}

/**
 * 前面几段给人看，去掉了 hc 不认的字符，太长还会截短，都可能让两个 worker 看起来一样；末尾 4 位由原文算出，靠它不重名。
 * 放不下时先丢 run：终端本来就挂在协调者下面。
 */
export function terminalName(w: WorkerId): string {
  const join = (...parts: string[]) => parts.filter(Boolean).join("-");
  const cut = (s: string, max: number) => s.slice(0, max).replace(/-+$/, "");
  const hash = Bun.hash(JSON.stringify([w.repo, w.run, w.task, w.role])).toString(36).slice(-HASH_LEN).padStart(HASH_LEN, "0");
  const full = join("orch", slug(w.run), slug(w.task), slug(w.role), hash);
  if (full.length <= NAME_MAX) return full;
  const tail = join(cut(slug(w.role), ROLE_MAX), hash);
  return join("orch", cut(slug(w.task), NAME_MAX - "orch--".length - tail.length), tail);
}

export function tabTitle(task: string, title: string, stage: string): string {
  if (stage === "done") return `${task} ${title} ✓`;
  if (stage === "failed") return `${task} ${title} ✗`;
  return `${task} ${title} · ${stage}`;
}

export function coordinatorTitle(run: string, mode: string): string {
  return `编排 · ${run} · ${mode}`;
}

export function paneTitle(role: string, attempt: number): string {
  const label = ROLE_LABELS[role] ?? role;
  return attempt > 1 ? `${label} #${attempt}` : label;
}
