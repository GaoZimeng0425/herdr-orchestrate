import { existsSync, rmSync } from "node:fs";
import type { Args } from "./args";
import { checkable, checkDir, checksAt, conclude, failureIn, inProgress, outdated, stopCheck, updateTask, whyRed } from "./checks";
import { HOME, loadConfig, loadPlan, need, repoRoot, unitsText } from "./context";
import { Exit, type Code } from "./errors";
import { unitRow } from "./ledger";
import { endFile, endOf, startLogged, tailOf, type Ended } from "./limited";
import { startOf } from "./proc";
import { placeFor } from "./remote";
import { mustNotDisturb } from "./shared-dir";
import { snapshotAt } from "./snapshot";
import { loadState, storeDir, type Check, type Checking, type RunState, type TaskState } from "./state";

// orch check：在实现者的目录里跑计划里这个任务的 verify，记下是哪个提交、过没过。唯一一条 worker 能运行的 orch 命令。

const short = (sha: string): string => sha.slice(0, 12);

type Want = Pick<Checking, "sha" | "cmd" | "dir">;

/** 同一个提交上整条最多没过几遍，不分原因。第二遍留给环境刚修好的；再往后，整条重跑看不出新东西，只是花时间。 */
const MAX_RED = 2;

/** 不能由 orch 跑的 */
const BY_HAND = "照 brief 的 VERIFY 自己跑，把命令和输出写进 evidence";

/** 没过以后怎么办，看是哪一种。 */
const NEXT: Partial<Record<Code, string>> = {
  VERIFY_FAILED: "从输出里找出红的是哪几条，只单独重跑它们，按守则「红了的测试」办",
  VERIFY_TIMED_OUT: "看输出停在哪一条：卡住了的，只单独跑那一条，修好再提交；本来就要这么久的，写进结果文件的 questions，请协调者把项目 .orch.toml 的 [defaults] 里的 verify_minutes 调大",
  VERIFY_CANNOT_RUN: "看输出里缺的是哪个：你该提交的（脚本没提交、没有可执行权限），补上再提交；机器上没装的，装好、单独试过能用了，再运行一次；命令本身写错了的，写进结果文件的 questions，请协调者改计划",
};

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
    const runs = old !== undefined && inProgress(old);
    if (old && isFor(old, want) && (runs || endOf(old.log))) return t;
    if (runs && !endOf(old.log)) throw new Exit("CHECK_RUNNING", `${short(old.sha)} 上的那遍 orch check 还在跑，现在不能另跑一份。等它跑完再来，到了时限它会自己停`);
    const red = (t.checks ?? []).filter((c) => c.sha === sha && c.cmd === cmd && !c.passed && !outdated(c, minutes));
    if (red.length >= MAX_RED) throw new Exit("CHECK_LIMIT", [
      `${short(sha)} 上整条跑过 ${red.length} 次都没过，不再跑：${whyRed(red)}`,
      NEXT[failureIn(red.at(-1)!).code],
      "改了代码、提交以后重新算。判成偶发的、是环境的毛病而且修好了的，照常交，evidence 里写明：评审者看得到这几次，会自己再验",
    ].join("\n"));
    // 旧提交上跑完了没人记的，不要了
    if (old) rmSync(endFile(old.log), { force: true });
    // 没跑完、没记下的也占着号：不写进别人的日志
    const path = (n: number) => `${storeDir(repo, run)}/results/${task}-check-${n}.log`;
    let n = (t.checks?.length ?? 0) + 1;
    while (existsSync(path(n))) n++;
    const pid = startLogged(cmd, dir, minutes, path(n));
    // 它自己到点会停，多给一分钟收拾
    return { ...t, checking: { pid, started: startOf(pid), sha, cmd, dir, minutes, log: path(n), until: Date.now() + (minutes + 1) * 60_000 } };
  }).tasks[task]!;
  return had(now) ?? now.checking!;
}

/** 等它跑完。没跑完就不在了（被杀、关机），返回空。 */
function waitFor(repo: string, run: string, task: string, job: Checking): Ended | undefined {
  // orch wait、orch spawn 也会记账、收走结果：账本里登记的不是这一遍了，就是已经记好了
  const settled = () => loadState(repo, run).tasks[task]?.checking?.log !== job.log;
  // 看文件便宜，查进程要起 ps：每两秒查一次就够
  for (let i = 1; endOf(job.log) === undefined; i++) {
    if (i % 20 === 0 && (settled() || !inProgress(job))) break;
    Bun.sleepSync(100);
  }
  return endOf(job.log);
}

export function cmdCheck(args: Args): void {
  const [runName, task] = [need(args.pos[0], "run"), need(args.pos[1], "task")];
  const repo = args.opt.repo?.[0] ?? repoRoot();
  const s = loadState(repo, runName);
  const terminal = unitRow(unitsText(repo, runName), task)?.terminal;
  const w = s.tasks[task]?.workers.find((x) => x.address === terminal);
  if (!s.tracked) throw new Exit("OLD_LEDGER", `编排 ${runName} 的账本是升级前建的，记不了这一遍。${BY_HAND}`);
  if (!s.tasks[task]) throw new Exit("NO_TASK", `编排 ${runName} 里没有任务 ${task}`);
  if (!w) throw new Exit("NO_WORKER", `任务 ${task} 现在没有实现者`);
  const cmd = s.planned ? loadPlan(repo, runName).tasks.find((t) => t.id === task)?.verify : undefined;
  if (!cmd) throw new Exit("NO_VERIFY", `计划里没给任务 ${task} 写 verify。${BY_HAND}`);
  if (w.machine) throw new Exit("OTHER_MACHINE", `任务 ${task} 在 ${w.machine} 上做，orch 只在协调者这台跑。${BY_HAND}`);
  const dir = checkable(s, w) ? checkDir(s, w) : undefined;
  if (!dir) throw new Exit("NOT_IN_WORKTREE", `这里不是任务 ${task} 自己的 worktree。自己建了的，到那里面再运行一次；没有的，${BY_HAND}`);

  const cfg = loadConfig(repo);
  const place = placeFor(cfg, repo, HOME, undefined);
  const before = snapshotAt(place, dir);
  const old = s.tasks[task]?.checking;
  const runs = old !== undefined && inProgress(old);
  const want: Want = { sha: before.head, cmd, dir };
  if (before.dirty.length > 0) {
    // 正在跑的那遍会在目录里放临时文件，分不出是它放的还是 worker 改的：接着等，跑完那一刻还在的就不算数
    if (runs && isFor(old, want)) process.stdout.write(`目录里有没提交的：测试自己放的不用管；是你改的，先提交再运行一次，不然跑完也不算数\n${before.dirty.join("\n")}\n`);
    else throw new Exit("UNCOMMITTED", `${dir} 里有没提交的改动，现在跑的不算 ${short(before.head)} 的。先提交或清掉，再来一次：\n${before.dirty.join("\n")}`);
  }
  const at = (now: RunState) => checksAt(now, task, before.head).filter((c) => c.cmd === cmd);
  const done = at(s).find((c) => c.passed);
  if (done) return void process.stdout.write(`${short(before.head)} 上已经过了，不重跑。输出在 ${done.log}\n`);
  mustNotDisturb(s, task, dir, undefined);
  if (runs && !isFor(old, want) && stopCheck(old)) process.stdout.write(`${short(old.sha)} 上的那遍还在跑，但代码、命令或目录已经换了，停掉了\n`);

  const minutes = cfg.defaults.verify_minutes;
  const job = begin(repo, runName, task, want, minutes, old?.log);
  const log = job.log;
  if (log === old?.log) process.stdout.write("上一次运行的那遍没等完，接着等它的结果，不另跑一份\n");
  const ended = "passed" in job ? undefined : waitFor(repo, runName, task, job);
  const { check, moved } = "passed" in job ? { check: job, moved: undefined } : conclude(repo, runName, task, job, ended);
  if (moved && !check) throw new Exit("DIR_CHANGED", [
    `跑完以后目录和跑之前不一样，这次不算数（输出在 ${log}）：`,
    ...(moved.headFrom !== moved.headTo ? [`  提交从 ${short(moved.headFrom)} 变成了 ${short(moved.headTo)}`] : []),
    ...[...moved.appeared, ...moved.vanished].map((l) => `  ${l}`),
    "命令自己留下的，清掉并让它以后不留（写进 .gitignore 或测试里收拾）；是你改的，先提交。再来一次",
  ].join("\n"));
  if (!check) throw new Exit("CHECK_INTERRUPTED", `这次不算数：没跑完就被停掉了，或者跑的时候目录变了（输出在 ${log}）。再运行一次`);
  const past = at(loadState(repo, runName)).filter((c) => c.log !== log);
  if (check.passed) return void process.stdout.write(`过了，记在 ${short(before.head)} 上，输出在 ${log}${past.length > 0 ? `。这个提交上之前有 ${past.length} 次没有过：评审者看得到，把红的是哪几条、为什么写进 evidence` : ""}\n`);
  const why = failureIn(check);
  throw new Exit(why.code, [
    `${why.message}（这个提交上第 ${past.length + 1} 次）：${cmd}`,
    `完整输出 ${log}，最后几行：`,
    ...tailOf(log),
    ...(NEXT[why.code] ? [NEXT[why.code]!] : []),
    ...(moved ? ["目录里多出来的先清掉，不然再运行会被拦下"] : []),
  ].join("\n"));
}
