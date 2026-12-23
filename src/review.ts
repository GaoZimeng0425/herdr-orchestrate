/** 评审结果要对照的东西，都来自账本里这个评审 worker 的记录。 */
export interface ReviewCheck {
  /** 起它时附上的验收点（任务 brief 的 ACCEPTANCE） */
  readonly acceptance: readonly string[];
  /** 这次要评的提交，全长 */
  readonly sha?: string;
  /** 把结果里写的提交号（可能是短的）在评审 worker 那台的仓库里换成长的样子；不是那边的提交返回 undefined */
  readonly fullSha: (sha: string) => string | undefined;
}

const VERDICTS = ["live-verified", "unit-test-verified", "type-check-only", "verifier-blocked", "verifier-failed"];
const SEVERITIES = ["blocker", "major", "minor"];
const STATUSES = ["pass", "fail", "unverifiable"];

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const filled = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const listed = (allowed: readonly string[], v: unknown) => allowed.includes(v as string);
const short = (sha: string) => sha.slice(0, 12);
const blocking = (findings: unknown) =>
  Array.isArray(findings) && findings.some((f) => isObj(f) && (f.severity === "blocker" || f.severity === "major"));

/**
 * 评审结果合格返回空数组；否则每条是一个问题，写给协调者看，他照着让评审者补全，或者重评。
 * 只查交了结论的结果（outcome 是 succeeded）；blocked、failed 的结果没有可查的结论。
 */
export function reviewProblems(result: unknown, want: ReviewCheck): string[] {
  if (!isObj(result)) return ["结果文件不是一个 JSON 对象"];
  if (result.outcome !== "succeeded") return [];
  return [
    ...(!listed(VERDICTS, result.verdict) ? [`verdict 不是五档之一（${VERDICTS.join(" / ")}）：现在是 ${JSON.stringify(result.verdict)}`] : []),
    ...findingProblems(result.findings),
    ...headProblems(result.head_sha, want),
    ...coverageProblems(result.coverage, want.acceptance, result.findings, result.verdict),
  ];
}

/** 写成字符串的行号也认：意思没有歧义，不值得打回。 */
const lineNumber = (v: unknown): boolean => (typeof v === "number" && Number.isInteger(v) && v >= 0) || (typeof v === "string" && /^\d+$/.test(v));

function findingProblems(findings: unknown): string[] {
  if (!Array.isArray(findings)) return ["findings 不是数组（没有发现就交空数组）"];
  return findings.flatMap((f: unknown, i: number) => {
    const at = `findings 第 ${i + 1} 条`;
    if (!isObj(f)) return [`${at} 不是对象`];
    const p: string[] = [];
    if (!filled(f.file)) p.push(`${at} 缺 file`);
    if (!lineNumber(f.line)) p.push(`${at} 的 line 要是行号（整数；没有具体行写 0）`);
    if (!listed(SEVERITIES, f.severity)) p.push(`${at} 的 severity 只能是 ${SEVERITIES.join(" / ")}，现在是 ${JSON.stringify(f.severity)}`);
    if (!filled(f.summary)) p.push(`${at} 缺 summary`);
    if (!filled(f.evidence)) p.push(`${at} 缺 evidence（能复现它的命令输出或路径；拿不出证据的不报）`);
    return p;
  });
}

/** 评的是别的提交：补字段没有用，只能重评。 */
export function otherCommit(result: unknown, want: ReviewCheck): boolean {
  const full = isObj(result) && filled(result.head_sha) ? want.fullSha(result.head_sha.trim()) : undefined;
  return want.sha !== undefined && full !== undefined && full !== want.sha;
}

function headProblems(head: unknown, want: ReviewCheck): string[] {
  if (!filled(head)) return ["缺 head_sha（评审的是哪个提交）"];
  if (want.sha === undefined) return [];
  const full = want.fullSha(head.trim());
  if (full === undefined) return [`head_sha "${head}" 不是评审 worker 那台仓库里的提交`];
  return full === want.sha ? [] : [`head_sha 对不上：结果评的是 ${short(full)}，这次要评的是 ${short(want.sha)}。在要评的提交上重新起评审`];
}

function coverageProblems(coverage: unknown, acceptance: readonly string[], findings: unknown, verdict: unknown): string[] {
  const total = acceptance.length;
  if (!Array.isArray(coverage)) return [`缺 coverage：任务 brief 有 ${total} 条验收点，结果文件要按编号逐条交代`];
  const p: string[] = [];
  const failed: number[] = [];
  const seen = new Set<number>();
  coverage.forEach((c: unknown, i: number) => {
    const at = `coverage 第 ${i + 1} 个`;
    if (!isObj(c)) { p.push(`${at}不是对象`); return; }
    const n = c.n;
    if (typeof n !== "number" || !Number.isInteger(n)) { p.push(`${at}的 n 要是验收点的编号`); return; }
    if (n < 1 || n > total) { p.push(`${at}的 n 是 ${n}，任务 brief 只有 ${total} 条验收点`); return; }
    if (seen.has(n)) { p.push(`coverage 里第 ${n} 条验收点交代了两次`); return; }
    seen.add(n);
    const item = `coverage 第 ${n} 条`;
    if (!listed(STATUSES, c.status)) { p.push(`${item}的 status 只能是 ${STATUSES.join(" / ")}，现在是 ${JSON.stringify(c.status)}`); return; }
    if (c.status === "unverifiable") {
      if (!filled(c.reason)) p.push(`${item}验不了，要带 reason 写明为什么`);
      if (verdict === "live-verified") p.push(`${item}验不了，verdict 却是 live-verified：真机上验过就不该有验不了的`);
    } else {
      if (!filled(c.evidence)) p.push(`${item}判 ${c.status}，要带 evidence（怎么确认的）`);
      if (c.status === "fail") failed.push(n);
    }
  });
  const missing = acceptance.map((_, i) => i + 1).filter((n) => !seen.has(n));
  if (missing.length > 0) p.push(`coverage 缺第 ${missing.join("、")} 条（任务 brief 共 ${total} 条验收点，一条不能漏）`);
  if (failed.length > 0 && !blocking(findings)) p.push(`coverage 第 ${failed.join("、")} 条判 fail，findings 里却没有 blocker 或 major：验收点不过就是 major，补上，或者改掉这几条的结论`);
  return p;
}
