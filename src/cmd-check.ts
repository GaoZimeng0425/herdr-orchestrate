import { existsSync, rmSync } from "node:fs";
import type { Args } from "./args";
import { checkable, checkDir, checksAt } from "./checks";
import { Exit, HOME, loadConfig, loadPlan, need, repoRoot, unitsText } from "./context";
import { unitRow } from "./ledger";
import { endFile, endOf, startLogged, stopTree, tailOf, type End, type Ended } from "./limited";
import { startOf, stillRuns } from "./proc";
import { placeFor } from "./remote";
import { mustNotDisturb } from "./shared-dir";
import { diffSnapshots, snapshotAt } from "./snapshot";
import { loadState, storeDir, updateState, withTask, type Check, type Checking, type RunState, type TaskState } from "./state";

// orch check：在实现者的目录里跑计划里这个任务的 verify，记下是哪个提交、过没过。唯一一条 worker 能运行的 orch 命令。

const short = (sha: string): string => sha.slice(0, 12);

/** 改这个任务在账本里的样子。 */
const updateTask = (repo: string, run: string, task: string, change: (t: TaskState) => TaskState): RunState =>
  updateState(repo, run, (now) => (now.tasks[task] ? withTask(now, task, change(now.tasks[task])) : now));

type Want = Pick<Checking, "sha" | "cmd" | "dir">;

/** 是不是同一遍。目录也要一样：worker 可能换了一个 worktree，原来的已经删了。 */
const isFor = (c: Checking, want: Want): boolean => c.sha === want.sha && c.cmd === want.cmd && c.dir === want.dir;

/**
 * 已经在跑、或者跑完了还没记的，接着用；没有才另起。查和起在一把锁里：同时来的两个只会起一份。
 * seen 是先前看到在跑的那遍的日志：拿到锁时它可能刚被别人记好了，直接用那条。
 */
function begin(repo: string, run: string, task: string, want: Want, minutes: number, seen: string | undefined): Checking | Check {
  const { sha, cmd, dir } = want;
  const had = (t: TaskState) => t.checks?.find((c) => c.sha === sha && c.cmd === cmd && (c.passed || c.log === seen));
  const now = updateTask(repo, run, task, (t) => {
    if (had(t)) return t;
    const old = t.checking;
    const runs = old !== undefined && stillRuns(old);
    if (old && isFor(old, want) && (runs || endOf(old.log))) return t;
    if (runs) throw new Exit(1, `另一个 orch check 刚开始跑 ${short(old.sha)}，等它跑完再来`);
    // 旧提交上跑完了没人记的，不要了
    if (old) rmSync(endFile(old.log), { force: true });
    // 没跑完、没记下的也占着号：不写进别人的日志
    const path = (n: number) => `${storeDir(repo, run)}/results/${task}-check-${n}.log`;
    let n = (t.checks?.length ?? 0) + 1;
    while (existsSync(path(n))) n++;
    const pid = startLogged(cmd, dir, minutes, path(n));
    return { ...t, checking: { pid, started: startOf(pid), sha, cmd, dir, log: path(n) } };
  }).tasks[task]!;
  return had(now) ?? now.checking!;
}

/** 等它跑完。没跑完就不在了（被杀、关机），返回空。 */
function waitFor(job: Checking, minutes: number): Ended | undefined {
  // 它自己到点会停。多等一分钟还没结果，就是出了别的事（比如 ps 用不了，看不出它不在了），不死等
  const deadline = Date.now() + (minutes + 1) * 60_000;
  // 看文件便宜，查进程要起 ps：每两秒查一次就够
  for (let i = 1; endOf(job.log) === undefined; i++) {
    if (i % 20 === 0 && (Date.now() > deadline || !stillRuns(job))) break;
    Bun.sleepSync(100);
  }
  return endOf(job.log);
}

/** 这一遍了结了：有结果的记进账本。几个人一起等的，只记一次；返回记下的那条，没有就是不算数。 */
function settle(repo: string, run: string, task: string, job: Checking, end: End | undefined): Check | undefined {
  const mine = (c: { readonly log: string } | undefined) => c?.log === job.log;
  const checks = updateTask(repo, run, task, ({ checking, ...t }) => ({
    ...t,
    ...(checking && !mine(checking) ? { checking } : {}),
    ...(end && !t.checks?.some(mine) ? { checks: [...(t.checks ?? []), { sha: job.sha, cmd: job.cmd, log: job.log, passed: end === "passed" }] } : {}),
  })).tasks[task]?.checks;
  rmSync(endFile(job.log), { force: true });
  return checks?.find(mine);
}

export function cmdCheck(args: Args): void {
  const [runName, task] = [need(args.pos[0], "run"), need(args.pos[1], "task")];
  const repo = args.opt.repo?.[0] ?? repoRoot();
  const s = loadState(repo, runName);
  const terminal = unitRow(unitsText(repo, runName), task)?.terminal;
  const w = s.tasks[task]?.workers.find((x) => x.address === terminal);
  const cmd = s.planned ? loadPlan(repo, runName).tasks.find((t) => t.id === task)?.verify : undefined;
  const dir = w && checkable(s, w) ? checkDir(s, w) : undefined;
  if (!cmd || !dir) throw new Exit(1, `任务 ${task} 的 verify 不能由 orch 跑：计划里没写，或者不是在本机自己的 worktree 里。自己建了 worktree 的，到那里面再运行一次；没有的，照 brief 的 VERIFY 自己跑，把命令和输出写进 evidence`);

  const cfg = loadConfig(repo);
  const place = placeFor(cfg, repo, HOME, undefined);
  const before = snapshotAt(place, dir);
  const old = s.tasks[task]?.checking;
  const runs = old !== undefined && stillRuns(old);
  const want: Want = { sha: before.head, cmd, dir };
  if (before.dirty.length > 0) {
    // 正在跑的那遍会在目录里放临时文件，分不出是它放的还是 worker 改的：接着等，跑完那一刻还在的就不算数
    if (runs && isFor(old, want)) process.stdout.write(`目录里有没提交的：测试自己放的不用管；是你改的，先提交再运行一次，不然跑完也不算数\n${before.dirty.join("\n")}\n`);
    else throw new Exit(1, `${dir} 里有没提交的改动，现在跑的不算 ${short(before.head)} 的。先提交或清掉，再来一次：\n${before.dirty.join("\n")}`);
  }
  const at = (now: RunState) => checksAt(now, task, before.head).filter((c) => c.cmd === cmd);
  const done = at(s).find((c) => c.passed);
  if (done) return void process.stdout.write(`${short(before.head)} 上已经过了，不重跑。输出在 ${done.log}\n`);
  mustNotDisturb(s, task, dir, undefined);
  if (runs && !isFor(old, want)) {
    process.stdout.write(`${short(old.sha)} 上的那遍还在跑，代码、命令或目录已经换了，停掉它\n`);
    stopTree(old.pid);
  }

  const minutes = cfg.defaults.verify_minutes;
  const job = begin(repo, runName, task, want, minutes, old?.log);
  const log = job.log;
  if (log === old?.log) process.stdout.write("上一次运行的那遍没等完，接着等它的结果，不另跑一份\n");
  const ended = "passed" in job ? undefined : waitFor(job, minutes);
  // 开始跑的时候目录是干净的，不干净的上面就拦下了
  const moved = ended && diffSnapshots({ head: job.sha, dirty: [] }, ended.after);
  const check = "passed" in job ? job : settle(repo, runName, task, job, moved ? undefined : ended?.end);
  if (moved) throw new Exit(1, [
    `跑完以后目录和跑之前不一样，这次不算数（输出在 ${log}）：`,
    ...(moved.headFrom !== moved.headTo ? [`  提交从 ${short(moved.headFrom)} 变成了 ${short(moved.headTo)}`] : []),
    ...[...moved.appeared, ...moved.vanished].map((l) => `  ${l}`),
    "命令自己留下的，清掉并让它以后不留（写进 .gitignore 或测试里收拾）；是你改的，先提交。再来一次",
  ].join("\n"));
  if (!check) throw new Exit(1, `这次不算数：没跑完就被停掉了，或者跑的时候目录变了（输出在 ${log}）。再运行一次`);
  const past = at(loadState(repo, runName)).filter((c) => c.log !== log);
  if (check.passed) return void process.stdout.write(`过了，记在 ${short(before.head)} 上，输出在 ${log}${past.length > 0 ? `。这个提交上之前有 ${past.length} 次没过：评审者看得到，把红的是哪几条、为什么写进 evidence` : ""}\n`);
  throw new Exit(1, [
    ended?.end === "late" ? `跑了 ${minutes} 分钟还没完，已经停掉：${cmd}` : `没过（这个提交上第 ${past.length + 1} 次）：${cmd}`,
    `完整输出 ${log}，最后几行：`,
    ...tailOf(log),
    ended?.end === "late" ? "先看卡在哪一条，只单独跑那一条" : "从输出里找出红的是哪几条，只单独重跑它们，按守则「红了的测试」办",
  ].join("\n"));
}
