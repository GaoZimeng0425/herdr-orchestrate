import { existsSync } from "node:fs";
import { runningCheck } from "./checks";
import { fullShaAt } from "./context";
import { Exit } from "./errors";
import { hasExited, isWorking } from "./gone";
import { unitRow } from "./ledger";
import { FINAL } from "./plan";
import { runAt, type Place } from "./remote";
import { resultName, writtenSince } from "./results";
import { storeDir, type RunState, type Worker } from "./state";

// 评审直接用实现者的目录：装好的依赖、.env、编译缓存都在，不用再装一遍。代价是同一时间只能有一个人在里面动手。

/** 评审能共用的目录；没有就返回空，另外检出一个。目录在、但里面不是要评的样子，就报错：照它评会评错代码。 */
export function sharedDir(place: Place, s: RunState, units: string, task: string, sha: string): string | undefined {
  const whole = task === FINAL && s.final !== undefined;
  const owner = s.tasks[task]?.workers.find((w) => w.address === unitRow(units, task)?.terminal);
  // 直接在仓库根目录干活的不共用：那是用户自己的检出
  const dir = whole ? s.final!.worktree : s.tracked && owner?.mode === "branch" && owner.machine === place.machine ? owner.worktree : undefined;
  if (dir === undefined || runAt(place, ["test", "-e", dir]).code !== 0) return undefined;
  const head = fullShaAt({ ...place, repo: dir }, "HEAD");
  if (head !== sha) throw new Exit("DIR_AT_OTHER_COMMIT", `评审用的是实现者的目录 ${dir}，它现在在 ${head?.slice(0, 12) ?? "读不出来的提交"}，不是要评的 ${sha.slice(0, 12)}。要评的应该是它最新的提交：--sha 写错了就改，目录被人切走了就先切回来`);
  // 整体验证的目录里，验证命令会留下东西，cmd-verify.ts 已经核对过
  if (whole) return dir;
  // 刚提交过、还在接着改的，这一刻看着是干净的，评到一半代码就变了
  if (owner && !handedIn(s, task, owner) && isWorking(owner.address)) throw new Exit("WORKER_BUSY", `评审用的是实现者的目录 ${dir}，${owner.address}（${owner.role}）还在里面干活，没交结果。等 orch wait ${s.run} 说它交了再起；不等它了，先 hc kill ${owner.address}`);
  // 它的测试还在里面跑，两边会互相干扰；放的临时文件也会被当成没提交的改动
  const check = runningCheck(s.repo, s.run, task);
  if (check) throw new Exit("CHECK_RUNNING", `评审用的是实现者的目录 ${dir}，它的 orch check 还在里面跑（输出在 ${check.log}），到了 verify_minutes 会自己停。运行 orch wait ${s.run} 等它跑完再起，评审者还能直接用它的结果`);
  const dirty = runAt(place, ["git", "-C", dir, "status", "--porcelain"]).out;
  if (dirty) throw new Exit("UNCOMMITTED", `评审用的是实现者的目录 ${dir}，里面有没提交的改动，评的就不是 ${sha.slice(0, 12)} 了。先让它提交或清掉：\n${dirty}`);
  return dir;
}

/** 欠的结果交了没有。交了、还没用 orch result 读过的也算。 */
function handedIn(s: RunState, task: string, w: Worker): boolean {
  const path = `${storeDir(s.repo, s.run)}/results/${resultName(task, w.role, w.attempt)}`;
  return w.owes === undefined || (existsSync(path) && writtenSince(path, w.owes));
}

/** 正在这个目录里评审的人。已经退出的不算；查不到状态的算，它可能还活着。 */
export function reviewingIn(s: RunState, task: string, dir: string, machine: string | undefined): Worker | undefined {
  // 整体验证的评审者，不管角色的 worktree 配成什么，brief 里给的都是合好的那个目录
  const uses = (w: Worker) => (w.mode === "task" && w.worktree === dir) || (task === FINAL && s.final !== undefined);
  return s.tasks[task]?.workers.find((w) => uses(w) && w.machine === machine && !w.closed && w.owes !== undefined && !hasExited(w.address));
}

/** 有人在里面评审时，别人不能进去：改代码、换掉目录，评审看到的就变了；再进去一个评审者，两边跑的命令会互相干扰。 */
export function mustNotDisturb(s: RunState, task: string, dir: string, machine: string | undefined): void {
  const w = reviewingIn(s, task, dir, machine);
  if (w) throw new Exit("UNDER_REVIEW", `${w.address}（${w.role}）正在 ${dir} 里评审，现在动这个目录，它的结论就作废了。等 orch wait ${s.run} 说它交了、用 orch result 读过再来；不等它了，先 hc kill ${w.address}`);
}
