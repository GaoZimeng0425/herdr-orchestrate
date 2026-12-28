import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, relative } from "node:path";
import { Exit } from "./errors";
import { lastVerdict, ledgerLine, patchUnit, stateAfterReview, unitRow, type Conclusion, type LedgerRow, type UnitRow } from "./ledger";
import { replaceFile, withLock } from "./lock";
import { FINAL } from "./plan";
import { writtenSince } from "./results";
import { currentWorkers, loadState, saveState, storeDir, withTask, withWorker, type RunState, type Worker } from "./state";

// 记账：把 orch 自己知道的事写进 units.tsv 和 ledger.tsv。只管 tracked 的编排；旧账本由协调者手工记，这里不碰。

const readUnits = (dir: string) => readFileSync(`${dir}/units.tsv`, "utf8");
const readLedger = (dir: string) => readFileSync(`${dir}/ledger.tsv`, "utf8");

function appendVerdict(dir: string, row: LedgerRow): void {
  const text = readLedger(dir);
  replaceFile(`${dir}/ledger.tsv`, `${text}${text.endsWith("\n") ? "" : "\n"}${ledgerLine(row)}\n`);
}

export interface Spawned {
  readonly task: string;
  readonly title: string;
  readonly role: string;
  /** 评审不改动行里记的实现者：分支、目录、终端都还是它的 */
  readonly review: boolean;
  /** 只读的角色。它来给别人的任务帮忙（比如实现之前先调研）时，不动那一行 */
  readonly readOnly: boolean;
  readonly branch: string;
  readonly brief: string;
  readonly retry: boolean;
  /** 这次才占上名额，见 gate.ts。先后从过闸门那一刻算，不是从这里算 */
  readonly fresh: boolean;
}

/** worker 起来了：记它的地址，任务进入 running 或 review。这时任务还没送达，但它已经占着目录了。 */
export function recordSpawn(repo: string, run: string, worker: Worker, f: Spawned, tab: string): void {
  const dir = storeDir(repo, run);
  withLock(dir, () => {
    const s = loadState(repo, run);
    const withTab = { ...s, tasks: { ...s.tasks, [f.task]: { ...s.tasks[f.task], title: f.title, tab, workers: s.tasks[f.task]?.workers ?? [], ...(f.fresh ? { since: s.starting?.find((x) => x.pid === process.pid)?.at ?? Date.now() } : {}) } } };
    // 先算好再写：表读不出来时，run.json 也不留下半截
    const before = s.tracked ? readUnits(dir) : undefined;
    const units = before === undefined ? undefined : unitsAfterSpawn(before, dir, worker, f);
    const next = withWorker(units === before ? withTab : withoutDebt(withTab, f, unitRow(before ?? "", f.task)?.terminal), f.task, s.tracked ? { ...worker, owes: Date.now() } : worker);
    // 记成在跑了，闸门那里占的位置就还回去
    saveState(s.starting ? { ...next, starting: s.starting.filter((x) => x.pid !== process.pid) } : next);
    if (units !== undefined) replaceFile(`${dir}/units.tsv`, units);
  });
}

/** 换人接手了：原来那个实现者欠的结果不用等了。 */
function withoutDebt(s: RunState, f: Spawned, owner: string | undefined): RunState {
  const old = f.review ? undefined : s.tasks[f.task]?.workers.find((w) => w.address === owner);
  if (!old) return s;
  const { owes: _, ...rest } = old;
  return withWorker(s, f.task, rest);
}

function unitsAfterSpawn(units: string, dir: string, worker: Worker, f: Spawned): string {
  const row = unitRow(units, f.task);
  if (row && f.readOnly && !f.review && row.role !== f.role) return units;
  const brief = relative(dir, f.brief);
  return patchUnit(units, f.task, {
    ...(row ? {} : { title: f.title, role: f.role }),
    state: f.review ? "review" : "running",
    ...(f.review ? {} : { ...(f.branch ? { branch: f.branch } : {}), worktree: worker.worktree, terminal: worker.address, brief: brief.startsWith("..") ? f.brief : brief }),
    ...(f.retry ? { attempts: String((Number(row?.attempts) || 0) + 1) } : {}),
  });
}

/** 这个任务有没有人改过代码：计划里的角色会改，或者派过会改的。改过就必须评审。 */
export function changesCode(s: RunState, role: string, task: string, readOnly: (role: string) => boolean): boolean {
  return !readOnly(role) || (s.tasks[task]?.workers ?? []).some((w) => !readOnly(w.role));
}

export interface Recorded {
  /** 结果文件另存到了哪；同一份内容以前存过就没有 */
  readonly archive?: string;
  readonly state: string;
  /** 这份结果以前记过、不能再改的结论：评审者改过目录，自己清干净了也不算数 */
  readonly conclusion?: Conclusion;
  /** 这次把状态改了 */
  readonly moved: boolean;
}

export interface Read {
  readonly task: string;
  readonly role: string;
  /** results/ 下的文件名和内容 */
  readonly file: string;
  readonly text: string;
  /** worker 自己报了失败 */
  readonly failed: boolean;
  /** worker 停下来问了 */
  readonly blocked: boolean;
  /** 评审的结论；不是评审、或者评审者没评成，就没有 */
  readonly verdict?: { readonly conclusion: Conclusion; readonly depth: string; readonly sha: string };
  /** 实现者报的分支：不是 orch 建的 worktree，只能听它说。只读角色报的不算 */
  readonly branch?: string;
}

/** 另存一份：同一个 worker 修完会改写同一个文件，不存上一版就没了。 */
function archive(dir: string, file: string, text: string): string {
  const history = `${dir}/results/history`;
  mkdirSync(history, { recursive: true });
  const stem = basename(file, ".json");
  const n = readdirSync(history).filter((f) => f.startsWith(`${stem}.`)).length + 1;
  writeFileSync(`${history}/${stem}.${n}.json`, text);
  return `results/history/${stem}.${n}.json`;
}

/** 读到一份合格的结果：新内容另存，评审的结论记进 ledger.tsv，任务走到下一个状态。同一份再读什么都不改。 */
export function recordResult(repo: string, run: string, worker: Worker, r: Read): Recorded {
  const dir = storeDir(repo, run);
  return withLock(dir, () => {
    const s = loadState(repo, run);
    const w = s.tasks[r.task]?.workers.find((x) => x.address === worker.address) ?? worker;
    const units = readUnits(dir);
    const row = unitRow(units, r.task);
    const state = row?.state ?? "";
    const hash = Bun.hash(r.text).toString(36);
    const conclusion = r.verdict?.conclusion;
    const paid = !r.blocked && writtenSince(`${dir}/results/${r.file}`, w.owes);
    // 内容和上次一样，但是后来重新交的：不重复记结论，欠的算还上
    if (w.recorded?.hash === hash && paid && w.owes !== undefined) {
      const { owes: _, told: __, ignored: ___, ...clear } = w;
      saveState(withWorker(s, r.task, clear));
    }
    if (r.verdict && w.recorded?.hash === hash && w.recorded.conclusion === "tainted") return { state, moved: false, conclusion: "tainted" };
    // 同一份结果，只有还在等结论的任务才值得再记（比如目录弄干净了、分支查得到了）；别的状态下再读一遍不留痕迹
    if (w.recorded?.hash === hash && (w.recorded.conclusion === conclusion || state !== "review")) return { state, moved: false };

    const saved = w.recorded?.hash === hash ? undefined : archive(dir, r.file, r.text);
    const branch = (w.mode === "branch" ? row?.branch : r.branch || row?.branch) || r.branch || "";
    if (r.verdict) appendVerdict(dir, { task: r.task, branch, head_sha: r.verdict.sha, verdict: r.verdict.depth, conclusion: r.verdict.conclusion, by: w.address, evidence: `results/${r.file}` });
    const next = stateAfterReview(state, conclusion);
    if (row && (next !== state || branch !== row.branch)) replaceFile(`${dir}/units.tsv`, patchUnit(units, r.task, { state: next, branch }));
    // 验过的又要修，名额和文件从现在起重新排
    const t = s.tasks[r.task];
    const back = next === "fixing" && state === "verified";
    // 交了就不欠了；停下来问的还欠着，答复以后它要接着做；上次发给它东西之前就交了的，也不算还上
    const { owes, told: _, ignored: __, unsure: ___, ...settled } = w;
        saveState(withWorker(back && t ? withTask(s, r.task, { ...t, since: Date.now() }) : s, r.task, { ...settled, delivered: true, ...(paid || owes === undefined ? {} : { owes }), recorded: { hash, ...(conclusion ? { conclusion } : {}), ...(r.failed ? { failed: true } : {}), ...(r.blocked ? { blocked: true } : {}) } }));
    return { ...(saved ? { archive: saved } : {}), state: next, moved: next !== state };
  });
}

function trackedRow(repo: string, run: string, task: string) {
  const dir = storeDir(repo, run);
  if (!loadState(repo, run).tracked) throw new Exit("OLD_LEDGER", `编排 ${run} 的账本是升级前建的，状态和结论照旧手工改 units.tsv 和 ledger.tsv`);
  const units = existsSync(`${dir}/units.tsv`) ? readUnits(dir) : "";
  const row = unitRow(units, task);
  if (!row) throw new Exit("NO_TASK", `units.tsv 里没有任务 ${task}`);
  return { dir, units, row };
}

/** accept 之前要看的：最近一条结论，和任务所在的行。git 要在锁外面查，所以先读出来。 */
export function acceptable(repo: string, run: string, task: string, readOnly: (role: string) => boolean): { readonly row: UnitRow; readonly last: LedgerRow | undefined } {
  const { dir, row } = trackedRow(repo, run, task);
  const s = loadState(repo, run);
  const last = lastVerdict(readLedger(dir), task);
  const code = changesCode(s, row.role ?? "", task, readOnly);
  const open = code ? ["review", "fixing", "verified"] : ["running", "review", "fixing", "verified"];
  if (code && !last) throw new Exit("NO_VERDICT", `任务 ${task} 还没有评审结论，不能直接确认。先起评审，再运行 orch result ${run} ${task} reviewer`);
  if (!open.includes(row.state ?? "")) throw new Exit("WRONG_STATE", `任务 ${task} 现在是 ${row.state}，没有在等确认`);
  // 确认的得是现在这次核对：上一次的说的是别的代码，确认了也不算数，还会把正在核对的关掉
  if (task === FINAL && s.final && (!currentWorkers(s.tasks[task]).at(-1)?.recorded || last?.head_sha !== s.final.sha)) throw new Exit("NO_VERDICT", `整体验证最近这次核对还没有结论，先运行 orch verify ${run} 看到哪一步了`);
  if (!code && !currentWorkers(s.tasks[task]).some((w) => w.recorded)) throw new Exit("RESULT_MISSING", `任务 ${task} 还没有交结果，先运行 orch result ${run} ${task} ${row.role}`);
  return { row, last };
}

/** 任务由协调者定了结局：谁还欠着结果，都不等了。 */
function settleAll(s: RunState, task: string): RunState {
  const t = s.tasks[task];
  return t ? withTask(s, task, { ...t, workers: t.workers.map(({ owes: _, ...w }) => w) }) : s;
}

/** 协调者确认一个 orch 不敢自己判通过的任务，确认的就是 seen 里最近评的那个提交。 */
export function acceptTask(repo: string, run: string, task: string, reason: string, readOnly: (role: string) => boolean, seen: ReturnType<typeof acceptable>): void {
  const dir = storeDir(repo, run);
  withLock(dir, () => {
    const now = acceptable(repo, run, task, readOnly);
    if (JSON.stringify(now) !== JSON.stringify(seen)) throw new Exit("CHANGED_MEANWHILE", `任务 ${task} 的账本刚被别的命令改过，看一眼 ledger.tsv 再决定`);
    const { row, last } = now;
    appendVerdict(dir, { task, branch: row.branch ?? "", head_sha: last?.head_sha ?? "", verdict: last?.verdict ?? "", conclusion: "accepted", by: "coordinator", evidence: reason });
    // 驳回了的条目，以后再要修也不带上
    const s = settleAll(loadState(repo, run), task);
    saveState(currentWorkers(s.tasks[task]).filter((w) => w.recorded?.conclusion === "fix").reduce((acc, w) => withWorker(acc, task, { ...w, recorded: { ...w.recorded!, waived: true } }), s));
    replaceFile(`${dir}/units.tsv`, patchUnit(readUnits(dir), task, { state: "verified" }));
  });
}

/** orch 看不见、只能由协调者说的：合并了、熔断了、放弃了、改判成要修，或者用户要重开熔断、放弃了的 */
export const MARKS = ["landed", "failed", "abandoned", "fixing", "ready"] as const;
export type Mark = (typeof MARKS)[number];

export function markTask(repo: string, run: string, task: string, mark: Mark): void {
  const dir = storeDir(repo, run);
  withLock(dir, () => {
    const { units, row } = trackedRow(repo, run, task);
    if (task === FINAL && ["landed", "abandoned"].includes(mark) && loadState(repo, run).final) throw new Exit("WRONG_STATE", `${FINAL} 是整体验证，不能记成 ${mark}：不用它就不管它，它不影响别的任务`);
    if (mark === "landed" && row.state !== "verified") throw new Exit("WRONG_STATE", `任务 ${task} 现在是 ${row.state}，只有 verified 的能记成 landed`);
    if (mark === "fixing" && !["review", "verified"].includes(row.state ?? "")) throw new Exit("WRONG_STATE", `任务 ${task} 现在是 ${row.state}，只有评审过的能改判成 fixing`);
    if (mark !== "landed" && row.state === "landed") throw new Exit("WRONG_STATE", `任务 ${task} 已经 landed，不能改成 ${mark}`);
    if (mark === "ready" && !["failed", "abandoned"].includes(row.state ?? "")) throw new Exit("WRONG_STATE", `任务 ${task} 现在是 ${row.state}，只有 failed 和 abandoned 的能重开`);
    const s = loadState(repo, run);
    const t = s.tasks[task];
    if (mark === "fixing" && t && row.state === "verified") saveState(withTask(s, task, { ...t, since: Date.now() }));
    if (["landed", "failed", "abandoned"].includes(mark)) saveState(settleAll(s, task));
    if (mark === "ready" && t) saveState(withTask(s, task, { ...t, reopened: Object.fromEntries(t.workers.map((w) => [w.role, Math.max(...t.workers.filter((x) => x.role === w.role).map((x) => x.attempt))])) }));
    replaceFile(`${dir}/units.tsv`, patchUnit(units, task, { state: mark, ...(mark === "ready" ? { attempts: "0" } : {}) }));
  });
}
