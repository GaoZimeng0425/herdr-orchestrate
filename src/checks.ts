import { SKILL_DIR } from "./context";
import type { Check, RunState, Worker } from "./state";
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

/** 这个提交上跑过什么、过没过，一条命令一行。先红后绿的把红的也写上，不然时红时绿就被盖住了。 */
export function ranLines(s: RunState, task: string, sha: string): readonly string[] {
  return [...Map.groupBy(checksAt(s, task, sha), (c) => c.cmd)].map(([cmd, runs]) => {
    const what = cmd.replace(/\s+/g, " ");
    const red = runs.filter((c) => !c.passed);
    const ok = runs.find((c) => c.passed);
    if (!ok) return `没过（跑了 ${red.length} 次）：${what}。输出在 ${logs(red)}`;
    return `过了，不用重跑：${what}。输出在 ${ok.log}${red.length > 0 ? `。过之前有 ${red.length} 次没过，输出在 ${logs(red)}：看红的是哪几条，按守则「红了的测试」判` : ""}`;
  });
}
