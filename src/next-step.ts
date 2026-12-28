import { resolve } from "node:path";
import type { Config } from "./config";
import { isReview } from "./context";
import { deciding, startingIn } from "./gate";
import { unitRow } from "./ledger";
import { FINAL } from "./plan";
import { changesCode } from "./record";
import { currentWorkers, latestOf, storeDir, type RunState, type Worker } from "./state";

// 占着名额、又没有人在干活的任务，下一步该协调者做什么。结果读过就不再叫醒他，忘了的话只有这里还看得出来。

const reviewers = (cfg: Config, workers: readonly Worker[]): readonly Worker[] => workers.filter((w) => cfg.roles[w.role] !== undefined && isReview(cfg.roles[w.role]!));

/** 不改代码的任务交了结果以后怎么办。架构师要留到方案定下来：一 accept 它的终端就关了，和用户定的时候还要问它。 */
export function afterResearch(cfg: Config, s: RunState, task: string, role: string): string {
  const accept = `orch accept ${s.run} ${task} --reason`;
  return cfg.roles[role]?.rules === "architect"
    ? `方案交了：照 references/design.md 和用户定、写下来，定好以后再 ${accept} "方案定了"`
    : `调研交了：抽查出处以后运行 ${accept} "<抽查了什么>"`;
}

/** 有人在干活、在等确认、不占名额的，都返回空。 */
export function nextStep(cfg: Config, s: RunState, units: string, task: string): string | undefined {
  const row = unitRow(units, task);
  if (!s.tracked || !row || (task === FINAL && s.final) || startingIn(s).some((x) => x.task === task)) return undefined;
  const latest = latestOf(currentWorkers(s.tasks[task]));
  // 还欠着结果的由 orch wait 管：在干活、停了没交、等答复，它每次都列着
  if (latest.some((w) => !w.closed && w.owes !== undefined)) return undefined;
  if (deciding(s, task, row.state ?? "")) return undefined;

  const owner = s.tasks[task]?.workers.find((w) => w.address === row.terminal);
  const role = owner?.role ?? row.role ?? "<角色>";
  const review = latestOf(reviewers(cfg, latest)).at(-1);
  const respawn = (extra: string) => `orch spawn ${s.run} ${task} ${role}${extra} --brief <新 brief>`;
  const judge = `orch spawn ${s.run} ${task} ${review?.role ?? "reviewer"} --sha <最新的提交> --task-brief ${resolve(storeDir(s.repo, s.run), row.brief ?? "")} --brief <评审 brief>`;
  if (row.state === "running") {
    if (!owner?.recorded) return `没有人在做，也没交过结果：${respawn("")}`;
    if (owner.recorded.failed) return `${role} 报了失败：按 failure.md 的重试表重派，${respawn(" --retry")}`;
    if (!changesCode(s, row.role ?? "", task, (r) => cfg.roles[r]?.read_only ?? false)) return afterResearch(cfg, s, task, row.role ?? "");
    return `${role} 交了，还没起评审：结果里有 questions 的先定下来，再 ${judge}`;
  }
  if (row.state === "review") {
    if (review?.recorded?.failed) return `评审者没评成：按 failure.md 处理，再 ${judge}`;
    if (review?.recorded?.conclusion === "blocked") return `验证被环境挡住了，结论不算数：资源空出来、或者把不够用的 verify_minutes 调大以后，${judge}`;
    if (review?.recorded?.conclusion === "stale") return `评审之后又有了新提交：${judge}`;
    return `没有有效的评审结论，也没人在评：${judge}`;
  }
  if (row.state === "fixing") {
    const key = `${review?.address}:${review?.recorded?.hash}`;
    const listed = review?.recorded?.conclusion === "fix" && !review.recorded.waived;
    if (!listed) return `改判成要修的：还没发的写成文件，orch fix ${s.run} ${task} --note <文件>；已经改好的，${judge}`;
    return (s.tasks[task]?.workers ?? []).some((w) => w.fixes?.some((f) => f.of.includes(key)))
      ? `修复交了，还没重新评审：${judge}`
      : `评审说要修，还没发给实现者：orch fix ${s.run} ${task}`;
  }
  return undefined;
}
