import { UNITS_HEADER, cell } from "./plan";
import type { Judgement } from "./verdict";

// units.tsv 和 ledger.tsv 由 orch 记的那部分：一行怎么改、一条结论怎么写、一个结论让任务走到哪个状态。只算，不读写文件。

/** 账本里的结论。前几个来自评审的判定；stale 评的不是分支最新的提交；unchecked 找不到分支，没法确认是不是最新；tainted 评审者的目录被改过；accepted 协调者确认 */
export type Conclusion = Exclude<Judgement, "failed"> | "stale" | "unchecked" | "tainted" | "accepted";

/** 评审已经结束，只等协调者或用户确认的结论 */
export const DECIDING: readonly string[] = ["unverified", "confirm", "unchecked", "tainted"] satisfies Conclusion[];

export const LEDGER_HEADER = "task\tbranch\thead_sha\tverdict\tconclusion\tby\tevidence";

export interface LedgerRow {
  readonly task: string;
  readonly branch: string;
  readonly head_sha: string;
  readonly verdict: string;
  readonly conclusion: string;
  readonly by: string;
  readonly evidence: string;
}

export function ledgerLine(r: LedgerRow): string {
  return [r.task, r.branch, r.head_sha, r.verdict, r.conclusion, r.by, r.evidence].map(cell).join("\t");
}

/** 这个任务最近一条结论。 */
export function lastVerdict(ledger: string, id: string): LedgerRow | undefined {
  const line = ledger.split("\n").slice(1).findLast((l) => l.split("\t")[0] === id);
  if (line === undefined) return undefined;
  const [task = "", branch = "", head_sha = "", verdict = "", conclusion = "", by = "", evidence = ""] = line.split("\t");
  return { task, branch, head_sha, verdict, conclusion, by, evidence };
}

const COLUMNS = UNITS_HEADER.split("\t");
export type UnitRow = Readonly<Record<string, string>>;

const toRow = (line: string): UnitRow => {
  const cells = line.split("\t");
  return Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i] ?? ""]));
};

export function unitRow(units: string, id: string): UnitRow | undefined {
  return units.split("\n").slice(1).filter(Boolean).map(toRow).find((r) => r.id === id);
}

/** 改一个任务的几列，别的行原样。表里没有这个任务（没写进计划就起了）就补一行。 */
export function patchUnit(units: string, id: string, patch: UnitRow): string {
  const line = (r: UnitRow) => COLUMNS.map((c) => cell(r[c] ?? "")).join("\t");
  const lines = units.split("\n").filter(Boolean);
  const at = lines.findIndex((l, i) => i > 0 && l.split("\t")[0] === id);
  const next = at < 0
    ? [...lines, line({ id, attempts: "0", ...patch })]
    : lines.map((l, i) => (i === at ? line({ ...toRow(l), ...patch }) : l));
  return `${next.join("\n")}\n`;
}

/**
 * 评审的结论让任务走到哪个状态。只有正在评的能变 verified：又派出去改的（running、fixing），旧评审说通过也不算。
 * 验过的任务，评审者改口说要修，就退回 fixing。其余结论等协调者处理，不动。
 */
export function stateAfterReview(state: string, conclusion: string | undefined): string {
  if (conclusion === "pass" && state === "review") return "verified";
  if (conclusion === "fix" && ["review", "verified"].includes(state)) return "fixing";
  return state;
}
