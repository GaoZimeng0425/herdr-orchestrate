// 结果文件的核对和评审结论的判定。规矩来自 SKILL.md 第 5 步和 references/store.md：这里把它们变成代码，
// 协调者照 orch 打出来的结论行动，不自己读 findings 数条数。

export const OUTCOMES = ["succeeded", "failed", "blocked"] as const;

const DEPTHS = ["live-verified", "unit-test-verified", "type-check-only", "verifier-blocked", "verifier-failed"] as const;
const SEVERITIES = ["blocker", "major", "minor"] as const;
type Severity = (typeof SEVERITIES)[number];

/** 任何角色的结果文件都要满足的两条。不满足时返回原因，满足时返回空。 */
export function resultProblem(result: unknown, task: string): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return "结果文件不是一个 JSON 对象";
  const r = result as Record<string, unknown>;
  if (r.task !== task) return `里面的 task 是 ${JSON.stringify(r.task)}，不是 ${task}，可能串了文件`;
  if (!OUTCOMES.includes(r.outcome as (typeof OUTCOMES)[number])) return `outcome 是 ${JSON.stringify(r.outcome)}，只能是 ${OUTCOMES.join(" / ")}`;
  return undefined;
}

export interface Finding {
  readonly severity: Severity;
  /** 文件:行；评审者没给就是空串 */
  readonly at: string;
  readonly summary: string;
}

/** 评审者说验不了的验收点 */
export interface Unverified {
  /** 验收点的编号，从 1 数；评审者没写对就没有 */
  readonly n?: number;
  readonly reason: string;
}

/** pass 通过；fix 有要修的；unverified 没发现问题，但有验收点没验；confirm 没发现问题，但只做了类型检查，要协调者确认；blocked 结论不算数（验证被挡，或评审者停下问了）；failed 评审者自己没评成 */
export type Judgement = "pass" | "fix" | "unverified" | "confirm" | "blocked" | "failed";

export interface Review {
  readonly judgement: Judgement;
  /** 为什么是这个结论，连下一步 */
  readonly why: string;
  /** 要写进 fix 文件发回实现者的：blocker 和 major */
  readonly fix: readonly Finding[];
  /** 不挡合并、留到收尾一次修的 */
  readonly minor: readonly Finding[];
  /** 没验的验收点；全验了就没有这一项 */
  readonly unverified?: readonly Unverified[];
}

/** coverage 的写法对不对由 review.ts 查，这里只挑出验不了的。 */
function unverifiedPoints(coverage: unknown): Unverified[] {
  if (!Array.isArray(coverage)) return [];
  return coverage.flatMap((c: unknown) => {
    const o = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
    if (o.status !== "unverifiable") return [];
    return [{ ...(typeof o.n === "number" ? { n: o.n } : {}), reason: typeof o.reason === "string" ? o.reason.trim() : "" }];
  });
}

/** 先用 resultProblem 核对过。格式不对时返回原因，对的时候返回结论。 */
export function judgeReview(result: Record<string, unknown>): Review | string {
  // 没评成的评审者（自己报了失败，或停下来问了）没有结论可查，不写 verdict 和 findings 也不算格式不对
  if (result.outcome !== "succeeded") {
    if (result.outcome === "failed") return { judgement: "failed", why: "评审者自己报了失败，原因在结果文件里，按 failure.md 的重试表处理", fix: [], minor: [] };
    const n = Array.isArray(result.questions) ? result.questions.length : 0;
    return { judgement: "blocked", why: `评审者停下来问了 ${n} 个问题，见结果文件的 questions；用 orch tell 回答后它接着评`, fix: [], minor: [] };
  }
  if (!DEPTHS.includes(result.verdict as (typeof DEPTHS)[number])) return `verdict 是 ${JSON.stringify(result.verdict)}，只能是 ${DEPTHS.join(" / ")}`;
  if (!Array.isArray(result.findings)) return `findings 是 ${JSON.stringify(result.findings)}，应该是列表`;
  const findings: Finding[] = [];
  for (const [i, raw] of result.findings.entries()) {
    const f = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const where = `findings 第 ${i + 1} 条`;
    if (!SEVERITIES.includes(f.severity as Severity)) return `${where}的 severity 是 ${JSON.stringify(f.severity)}，只能是 ${SEVERITIES.join(" / ")}`;
    if (typeof f.summary !== "string" || f.summary.trim() === "") return `${where}没有 summary`;
    const file = typeof f.file === "string" ? f.file.trim() : "";
    const line = typeof f.line === "number" && f.line > 0 ? String(f.line) : typeof f.line === "string" && /^\d+$/.test(f.line) ? f.line : "";
    findings.push({ severity: f.severity as Severity, at: file ? `${file}${line ? `:${line}` : ""}` : "", summary: f.summary.trim().replace(/\s+/g, " ") });
  }
  const minor = findings.filter((f) => f.severity === "minor");
  const fix = findings.filter((f) => f.severity !== "minor");
  const depth = result.verdict;
  const open = unverifiedPoints(result.coverage);
  const lists = { fix, minor, ...(open.length > 0 ? { unverified: open } : {}) };

  if (fix.length > 0) return { judgement: "fix", why: "有 blocker 或 major", ...lists };
  if (depth === "verifier-failed") return { judgement: "fix", why: "验证命令没过（verifier-failed），见结果文件的 evidence", ...lists };
  if (depth === "verifier-blocked") return { judgement: "blocked", why: "验证被环境挡住（verifier-blocked），这个结论不算数。资源空出来后重评，时限不够的先把 verify_minutes 调大，不要记成通过", ...lists };
  if (open.length > 0) return { judgement: "unverified", why: `没有 blocker 和 major，但有 ${open.length} 条验收点没验，不能记成通过。换个能验的办法把它们补验完，或者交给用户定`, ...lists };
  if (depth === "type-check-only") return { judgement: "confirm", why: "没有 blocker 和 major，但只做了类型检查（type-check-only）。没改行为的可以算通过；改了行为的不算，要重评到更深一档。改没改行为 orch 判不了，按 brief 定", ...lists };
  return { judgement: "pass", why: "没有 blocker 和 major", ...lists };
}

/**
 * 不挡这个任务、但要另派任务修的：这轮前面的任务带来的，本来算 blocker 或 major。开头怎么写见 roles/reviewer.md。
 * 没写明本来算哪级的也算：漏掉一个严重的，比多看一眼贵。
 */
export const needsOwnTask = (f: Finding): boolean =>
  f.severity === "minor" && /^「?前面任务带来的/.test(f.summary) && !/^「?前面任务带来的\s*[（(]\s*本来算\s*minor/i.test(f.summary);

/** 要修的条目的指纹：位置和一句话，不看大小写和空白，不看顺序和措辞之外的证据。两轮指纹相同就是原地不动。 */
export function fixFingerprint(review: Review): string {
  return review.fix.map((f) => `${f.at}|${f.summary}`.toLowerCase().replace(/\s+/g, " ")).sort().join("\n");
}
