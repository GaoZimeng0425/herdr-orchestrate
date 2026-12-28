import { existsSync, readFileSync } from "node:fs";
import type { Config } from "./config";
import type { Failure } from "./errors";
import { detectLoop, type Round } from "./loop";
import { resultName } from "./results";
import { currentWorkers, type RunState } from "./state";
import { fixFingerprint, judgeReview, type Review } from "./verdict";

// 修复是不是修不下去了：orch result 出结论时、orch fix 发清单之前都查一遍。

/** 之前某一轮要修的条目的指纹。那一轮没有结果文件、格式不对、或者结论不是要修，就是空：空的不参与比较。 */
function earlierFingerprint(task: string, role: string, attempt: number, dir: string): string {
  const path = `${dir}/${resultName(task, role, attempt)}`;
  if (!existsSync(path)) return "";
  try {
    const earlier = judgeReview(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>);
    return typeof earlier === "string" || earlier.judgement !== "fix" ? "" : fixFingerprint(earlier);
  } catch {
    return "";
  }
}

/** 要修的结论出来后看两件事：是不是在打转，是不是到了轮数上限。是就返回原因和做法，协调者按 failure.md 的「修复循环」办。 */
export function fixLoopProblem(cfg: Config, s: RunState, task: string, roleName: string, review: Review, dir: string): Failure | undefined {
  const rounds = currentWorkers(s.tasks[task]).filter((w) => w.role === roleName).sort((a, b) => a.attempt - b.attempt);
  const round = (rounds.at(-1)?.attempt ?? rounds.length) - (s.tasks[task]?.reopened?.[roleName] ?? 0);
  const loop = detectLoop(
    // 同一个提交重评，上次又没得出「要修」（被环境挡住、结果不合格），不是打转：中间没有叫人修过
    rounds.slice(0, -1).map((w): Round => {
      const fingerprint = earlierFingerprint(task, roleName, w.attempt, dir);
      const askedFix = s.tracked ? w.recorded?.conclusion === "fix" : fingerprint !== "";
      return w.sha !== undefined && w.sha === rounds.at(-1)?.sha && !askedFix ? { tree: "", fingerprint: "" } : { tree: w.tree ?? "", fingerprint };
    }),
    { tree: rounds.at(-1)?.tree ?? "", fingerprint: fixFingerprint(review) },
  );
  if (round >= cfg.defaults.max_review_rounds) {
    return { code: "REVIEW_LIMIT", message: `任务 ${task} 评审到上限了：这是第 ${round} 轮，max_review_rounds 就是这么多。不再派修复。剩下的要修的条目逐条裁定：值得修的另立任务，其余搁置或驳回，每条记进 decisions.tsv，并告诉用户` };
  }
  const escalate = "不要再照常派一轮修复。写一份新 brief，带上原 worker 试过什么、评审仍然要求的条目，起一个新 worker，模型升一档（orch spawn --model）；见 references/failure.md 的「修复循环」";
  if (loop?.kind === "oscillation") return { code: "FIX_LOOP", message: `任务 ${task} 在打转：第 ${round} 轮的代码和第 ${loop.round} 轮完全一样，修了又绕回原样。${escalate}` };
  if (loop?.kind === "stagnation") return { code: "FIX_LOOP", message: `任务 ${task} 在打转：第 ${round} 轮要修的条目和第 ${loop.round} 轮一模一样，连续两轮没动。${escalate}` };
  return undefined;
}
