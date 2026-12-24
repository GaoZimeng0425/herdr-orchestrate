import { SKILL_DIR } from "./context";
import type { Check, RunState, Worker } from "./state";

// 任务自己的 verify 由 orch 跑、按提交记账：是程序跑的，不是实现者的自述，评审者就不用在同一个提交上再跑一遍。

/** 它的 verify 能不能由 orch 跑：在本机、在自己的目录里干活的才行。别的照旧自己跑，评审者再跑一遍。 */
export const checkable = (s: RunState, w: Worker): boolean => Boolean(s.tracked && s.planned) && w.mode === "branch" && !w.machine;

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
