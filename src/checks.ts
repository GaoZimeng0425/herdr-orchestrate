import { rmSync } from "node:fs";
import { SKILL_DIR } from "./context";
import { describeFailure, type Failure } from "./errors";
import { endFile, endOf, stopTree, type Ended } from "./limited";
import { alive, stillRuns } from "./proc";
import { diffSnapshots, type SnapshotDiff } from "./snapshot";
import { loadState, updateState, withTask, type Check, type Checking, type RunState, type TaskState, type Worker } from "./state";
import { run } from "./sys";

// 任务自己的 verify 由 orch 跑、按提交记账：是程序跑的，不是实现者的自述，评审者就不用在同一个提交上再跑一遍。

/** 自己建目录的：项目要求 worker 用自己的命令建 worktree，账本里记的是仓库根目录。只读的也是 none，有起跑时的快照，不算。 */
const makesOwn = (w: Worker): boolean => w.mode === "none" && !w.snapshot && !w.sha;

/** 它的 verify 能不能由 orch 跑：在本机、在自己的目录里干活的才行。别的照旧自己跑，评审者再跑一遍。 */
export const checkable = (s: RunState, w: Worker): boolean => Boolean(s.tracked && s.planned) && (w.mode === "branch" || makesOwn(w)) && !w.machine;

/** 在哪个目录里跑。自己建目录的，是它运行这条命令时所在的 worktree；它不在里面就没有。 */
export const checkDir = (s: RunState, w: Worker): string | undefined => (makesOwn(w) ? worktreeHere(s.repo) : w.worktree);

/** 现在所在的、这个仓库的 worktree。主检出和编排所在的那个不算，那是用户自己的；别的仓库也不算，提交号对不上。 */
function worktreeHere(repo: string): string | undefined {
  const at = (cwd?: string) => run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"], cwd);
  const here = at();
  const [top, common, gitDir] = here.out.split("\n");
  const [home, homeCommon] = at(repo).out.split("\n");
  return here.code === 0 && common === homeCommon && gitDir !== common && top !== home ? top : undefined;
}

/** 给实现者照抄的命令。worker 不在仓库根目录里，所以写明账本在哪个仓库；不能由 orch 跑的没有。 */
export const checkCommand = (s: RunState, task: string, w: Worker, verify: string): string | undefined =>
  (verify && checkable(s, w) ? `${SKILL_DIR}/bin/orch check ${s.run} ${task} --repo '${s.repo.replaceAll("'", "'\\''")}'` : undefined);

export const checksAt = (s: RunState, task: string, sha: string): readonly Check[] => (s.tasks[task]?.checks ?? []).filter((c) => c.sha === sha);

const logs = (cs: readonly Check[]): string => cs.map((c) => c.log).join("、");

/** 这一遍为什么没过。加上原因之前记的，只知道没过。 */
export const failureIn = (c: Check): Failure => c.error ?? { code: "VERIFY_FAILED", message: "没过" };

/** 时限后来调大了，之前超时的那遍就说明不了什么：不算次数，也不告诉评审者。 */
export const outdated = (c: Check, minutes: number): boolean => failureIn(c).code === "VERIFY_TIMED_OUT" && c.minutes !== undefined && c.minutes < minutes;

/** 没过的几遍各是什么原因，一样的合在一起说。 */
export const whyRed = (red: readonly Check[]): string => [...Map.groupBy(red, (c) => describeFailure(failureIn(c)))]
  .map(([why, same]) => `${why}${same.length > 1 ? `（${same.length} 次）` : ""}，输出在 ${logs(same)}`).join("；");

/** 这个提交上跑过什么、过没过，一条命令一行。先红后绿的把红的也写上，不然时红时绿就被盖住了。minutes 是现在的时限。 */
export function ranLines(s: RunState, task: string, sha: string, minutes: number): readonly string[] {
  return [...Map.groupBy(checksAt(s, task, sha).filter((c) => !outdated(c, minutes)), (c) => c.cmd)].map(([cmd, runs]) => {
    const what = cmd.replace(/\s+/g, " ");
    const red = runs.filter((c) => !c.passed);
    const ok = runs.find((c) => c.passed);
    if (!ok) return `还没有过：${what}。${whyRed(red)}`;
    return `过了，不用重跑：${what}。输出在 ${ok.log}${red.length > 0 ? `。之前 ${red.length} 次没有过：${whyRed(red)}。有红的，看是哪几条，按守则「红了的测试」判` : ""}`;
  });
}

/** 改这个任务在账本里的样子。 */
export const updateTask = (repo: string, run: string, task: string, change: (t: TaskState) => TaskState): RunState =>
  updateState(repo, run, (now) => (now.tasks[task] ? withTask(now, task, change(now.tasks[task])) : now));

/** 这一遍了结了：有结果的记进账本。几个人一起等的，只记一次；返回记下的那条，没有就是不算数。 */
function settle(repo: string, run: string, task: string, job: Checking, ended: Ended | undefined): Check | undefined {
  const mine = (c: { readonly log: string } | undefined) => c?.log === job.log;
  const checks = updateTask(repo, run, task, ({ checking, ...t }) => ({
    ...t,
    ...(checking && !mine(checking) ? { checking } : {}),
    ...(ended && !t.checks?.some(mine) ? { checks: [...(t.checks ?? []), { sha: job.sha, cmd: job.cmd, log: job.log, minutes: job.minutes, passed: ended.error === null, ...(ended.error ? { error: ended.error } : {}) }] } : {}),
  })).tasks[task]?.checks;
  rmSync(endFile(job.log), { force: true });
  return checks?.find(mine);
}

/**
 * 跑完了（或者没跑完就没了）的一遍：记进账本。跑完时目录变了的，过了也不算数，返回变了什么。
 * 没过的，只是目录里多了、少了文件，照样记：多半是测试留下的，尤其是到时限停掉、来不及收拾的。换了提交的不记，说不清是哪个提交红了。
 */
export function conclude(repo: string, run: string, task: string, job: Checking, ended: Ended | undefined): { readonly check?: Check; readonly moved?: SnapshotDiff } {
  // 开始跑的时候目录是干净的，不干净的 orch check 当时就拦下了
  const moved = ended && diffSnapshots({ head: job.sha, dirty: [] }, ended.after);
  const red = moved && ended.error && moved.headFrom === moved.headTo ? ended.error : undefined;
  const left = moved ? [...moved.appeared, ...moved.vanished].join("、") : "";
  const counts = red ? { ...ended!, error: { ...red, message: `${red.message}；目录和跑之前不一样：${left}` } } : moved ? undefined : ended;
  return { check: settle(repo, run, task, job, counts), moved };
}

/**
 * 这一遍还在跑。没记下启动时间的，是在用不了 ps 的沙箱里起的：只能看进程号在不在，
 * 可能已经是别的程序了，所以过了时限就不算，也不能去停它。
 */
export const inProgress = (c: Checking): boolean => (c.started === "" ? alive(c.pid) && Date.now() < c.until : stillRuns(c));

/** 停掉一遍还在跑的。认不准进程的不停，返回 false。 */
export function stopCheck(c: Checking): boolean {
  if (c.started === "") return false;
  stopTree(c.pid);
  return true;
}

/**
 * 实现者的 orch check 还在跑就返回它。运行它的人可能早被杀了，命令还在目录里跑，评审要等它。
 * 跑完了没人记的顺手记上，评审者就不用重跑；跑的已经不是目录里现在的提交，结果没用了，停掉（停不了的照样要等）。
 */
export function runningCheck(repo: string, runName: string, task: string): Checking | undefined {
  const job = loadState(repo, runName).tasks[task]?.checking;
  if (!job) return undefined;
  // 先看进程再看结果：反过来的话，正好在中间跑完的会被当成没跑完
  const runs = inProgress(job);
  const ended = endOf(job.log);
  if (runs && !ended && (run(["git", "-C", job.dir, "rev-parse", "HEAD"]).out === job.sha || !stopCheck(job))) return job;
  conclude(repo, runName, task, job, ended);
  return undefined;
}
