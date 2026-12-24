import type { Args } from "./args";
import { checkable, checksAt } from "./checks";
import { Exit, HOME, loadConfig, loadPlan, need, repoRoot, unitsText } from "./context";
import { unitRow } from "./ledger";
import { runLogged, tailOf } from "./limited";
import { placeFor } from "./remote";
import { mustNotDisturb } from "./shared-dir";
import { diffSnapshots, snapshotAt } from "./snapshot";
import { loadState, storeDir, updateState, withTask, type Check } from "./state";

// orch check：在实现者的目录里跑计划里这个任务的 verify，记下是哪个提交、过没过。唯一一条 worker 能运行的 orch 命令。

const short = (sha: string): string => sha.slice(0, 12);

export function cmdCheck(args: Args): void {
  const [runName, task] = [need(args.pos[0], "run"), need(args.pos[1], "task")];
  const repo = args.opt.repo?.[0] ?? repoRoot();
  const s = loadState(repo, runName);
  const terminal = unitRow(unitsText(repo, runName), task)?.terminal;
  const w = s.tasks[task]?.workers.find((x) => x.address === terminal);
  const cmd = s.planned ? loadPlan(repo, runName).tasks.find((t) => t.id === task)?.verify : undefined;
  if (!w || !cmd || !checkable(s, w)) throw new Exit(1, `任务 ${task} 的 verify 不能由 orch 跑：计划里没写，或者它不在本机自己的 worktree 里干活。照 brief 的 VERIFY 自己跑，把命令和输出写进 evidence`);

  const cfg = loadConfig(repo);
  const place = placeFor(cfg, repo, HOME, undefined);
  const dir = w.worktree;
  const before = snapshotAt(place, dir);
  if (before.dirty.length > 0) throw new Exit(1, `${dir} 里有没提交的改动，现在跑的不算 ${short(before.head)} 的。先提交或清掉，再来一次：\n${before.dirty.join("\n")}`);
  const past = checksAt(s, task, before.head).filter((c) => c.cmd === cmd);
  const done = past.find((c) => c.passed);
  if (done) return void process.stdout.write(`${short(before.head)} 上已经过了，不重跑。输出在 ${done.log}\n`);
  mustNotDisturb(s, task, dir, undefined);

  const minutes = cfg.defaults.verify_minutes;
  const log = `${storeDir(repo, runName)}/results/${task}-check-${(s.tasks[task]?.checks?.length ?? 0) + 1}.log`;
  const end = runLogged(cmd, dir, minutes, log);
  const moved = diffSnapshots(before, snapshotAt(place, dir));
  if (moved) throw new Exit(1, [
    `跑完以后目录和跑之前不一样，这次不算数（输出在 ${log}）：`,
    ...(moved.headFrom !== moved.headTo ? [`  提交从 ${short(moved.headFrom)} 变成了 ${short(moved.headTo)}`] : []),
    ...[...moved.appeared, ...moved.vanished].map((l) => `  ${l}`),
    "命令自己留下的，清掉并让它以后不留（写进 .gitignore 或测试里收拾）；是你改的，先提交。再来一次",
  ].join("\n"));
  const check: Check = { sha: before.head, cmd, log, passed: end === "passed" };
  updateState(repo, runName, (now) => {
    const t = now.tasks[task];
    return t ? withTask(now, task, { ...t, checks: [...(t.checks ?? []), check] }) : now;
  });
  if (end === "passed") return void process.stdout.write(`过了，记在 ${short(before.head)} 上，输出在 ${log}${past.length > 0 ? `。这个提交上之前有 ${past.length} 次没过：评审者看得到，把红的是哪几条、为什么写进 evidence` : ""}\n`);
  throw new Exit(1, [
    end === "late" ? `跑了 ${minutes} 分钟还没完，已经停掉：${cmd}` : `没过（这个提交上第 ${past.length + 1} 次）：${cmd}`,
    `完整输出 ${log}，最后几行：`,
    ...tailOf(log),
    end === "late" ? "先看卡在哪一条，只单独跑那一条" : "从输出里找出红的是哪几条，只单独重跑它们，按守则「红了的测试」办",
  ].join("\n"));
}
