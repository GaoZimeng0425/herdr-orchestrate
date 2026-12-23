import { Exit, fullShaAt } from "./context";
import { unitRow } from "./ledger";
import { FINAL } from "./plan";
import { readiness, type TerminalInfo } from "./ready";
import { runAt, type Place } from "./remote";
import type { RunState, Worker } from "./state";
import { run } from "./sys";

// 评审直接用实现者的目录：装好的依赖、.env、编译缓存都在，不用再装一遍。代价是同一时间只能有一个人在里面动手。

/** 评审能共用的目录；没有就返回空，另外检出一个。目录在、但里面不是要评的样子，就报错：照它评会评错代码。 */
export function sharedDir(place: Place, s: RunState, units: string, task: string, sha: string): string | undefined {
  const whole = task === FINAL && s.final !== undefined;
  const owner = s.tasks[task]?.workers.find((w) => w.address === unitRow(units, task)?.terminal);
  // 直接在仓库根目录干活的不共用：那是用户自己的检出
  const dir = whole ? s.final!.worktree : s.tracked && owner?.mode === "branch" && owner.machine === place.machine ? owner.worktree : undefined;
  if (dir === undefined || runAt(place, ["test", "-e", dir]).code !== 0) return undefined;
  const head = fullShaAt({ ...place, repo: dir }, "HEAD");
  if (head !== sha) throw new Exit(1, `评审用的是实现者的目录 ${dir}，它现在在 ${head?.slice(0, 12) ?? "读不出来的提交"}，不是要评的 ${sha.slice(0, 12)}。要评的应该是它最新的提交：--sha 写错了就改，目录被人切走了就先切回来`);
  // 整体验证的目录里，验证命令会留下东西，cmd-verify.ts 已经核对过
  if (whole) return dir;
  const dirty = runAt(place, ["git", "-C", dir, "status", "--porcelain"]).out;
  if (dirty) throw new Exit(1, `评审用的是实现者的目录 ${dir}，里面有没提交的改动，评的就不是 ${sha.slice(0, 12)} 了。先让它提交或清掉：\n${dirty}`);
  return dir;
}

/** 正在这个目录里评审的人。已经退出的不算；查不到状态的算，它可能还活着。 */
export function reviewingIn(s: RunState, task: string, dir: string, machine: string | undefined): Worker | undefined {
  return s.tasks[task]?.workers.find((w) => {
    if (w.mode !== "task" || w.worktree !== dir || w.machine !== machine || w.closed || w.owes === undefined) return false;
    const got = run(["hc", "get", "--json", w.address]);
    return got.code !== 3 && !(got.code === 0 && readiness(JSON.parse(got.out) as TerminalInfo) === "exited");
  });
}

/** 有人在里面评审时，改代码的不能进去：评审看到的代码会变，结论也会作废。 */
export function mustNotDisturb(s: RunState, task: string, dir: string, machine: string | undefined): void {
  const w = reviewingIn(s, task, dir, machine);
  if (w) throw new Exit(1, `${w.address}（${w.role}）正在 ${dir} 里评审，现在让人改代码，评审就作废了。等 orch wait ${s.run} 说它交了、用 orch result 读过再来；不等它了，先 hc kill ${w.address}`);
}
