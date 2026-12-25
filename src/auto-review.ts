import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { acceptanceItems } from "./brief";
import type { Config, Role } from "./config";
import { HOME, SKILL_DIR, fullShaAt, isReview, loadPlan, stopLine } from "./context";
import { designHold } from "./design";
import { unitRow } from "./ledger";
import { placeFor, runAt } from "./remote";
import { resultName } from "./results";
import { currentWorkers, loadState, storeDir, type RunState, type Worker } from "./state";
import { BUN, run } from "./sys";
import { resultProblem } from "./verdict";

// 实现者交了合格的结果，下一步固定是起评审：要评的提交、任务 brief、写到哪，账本里都有，不用叫醒协调者。
// 有一样说不准就不起，把原因带给协调者。plan 级别每份 brief 都要用户看过，也不起。

export interface ReviewJob {
  readonly task: string;
  /** 交结果的实现者 */
  readonly from: Worker;
  readonly role: string;
  readonly sha: string;
  readonly taskBrief: string;
  /** 第几次起评审 */
  readonly attempt: number;
  /** 实现者自己定的小决定有几条 */
  readonly deviations: number;
  /** 它说跳过了的，和范围外的后续建议。没有别的步骤会看，起评审时说给协调者 */
  readonly skipped: readonly string[];
  readonly followups: readonly string[];
  readonly title: string;
  readonly branch: string;
  readonly verify: string;
}

/** 唯一的那个按评审校验的角色；没有或不止一个就返回几个。 */
export function onlyReviewer(cfg: Config): string | number {
  const names = Object.entries(cfg.roles).filter(([, r]) => r.result === "review").map(([name]) => name);
  return names.length === 1 ? names[0]! : names.length;
}

/**
 * 用单独的进程跑一条 orch 命令。起 worker 占的位置跟着进程走，没起成也会自己让出来。
 */
export const orchChild = (repo: string, ...args: string[]) => run([...BUN, `${SKILL_DIR}/bin/orch`, ...args], repo);

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

const said = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v)).replace(/\s+/g, " ").trim();

/** 这个角色交了结果，orch wait 会不会自己接着起评审。具体到某一份结果还要看 reviewJob。 */
export const autoReviewed = (s: RunState, role: Role): boolean => Boolean(s.tracked && s.planned) && (s.mode === "auto" || s.mode === "bypass") && !role.read_only && !isReview(role);

/** 能不能自动起评审。返回要起的；一句话是不能起的原因；空是这份结果本来就不归它管（提问、失败、只读角色的）。 */
export function reviewJob(cfg: Config, s: RunState, units: string, task: string, w: Worker): ReviewJob | string | undefined {
  const row = unitRow(units, task);
  const role = cfg.roles[w.role];
  if (!row || !role || !autoReviewed(s, role) || row.terminal !== w.address) return undefined;
  const dir = storeDir(s.repo, s.run);
  const result = readJson(`${dir}/results/${resultName(task, w.role, w.attempt)}`);
  if (result === undefined || resultProblem(result, task) || result.outcome !== "succeeded") return undefined;

  if (!["running", "fixing"].includes(row.state ?? "")) return `任务已经是 ${row.state}。它又提交了东西的话，对最新的提交重新起评审`;
  const stop = stopLine(s.repo, s.run);
  if (stop) return `standing.md 顶上写着「${stop}」`;
  const hold = designHold(s, task);
  if (hold) return hold;
  if (list(result.questions).length > 0) return "它留了问题在 questions 里";
  const reviewer = onlyReviewer(cfg);
  if (typeof reviewer === "number") return `配置里有 ${reviewer} 个 result = "review" 的角色，不知道该起哪个`;
  const branch = (w.mode === "branch" ? row.branch : text(result.branch)) || "";
  if (!branch || !text(result.head_sha)) return "结果里没写 head_sha，或者不知道分支是哪个";
  const place = placeFor(cfg, s.repo, HOME, w.machine);
  const head = fullShaAt(place, `refs/heads/${branch}`);
  if (head === undefined) return `找不到分支 ${branch}`;
  if (fullShaAt(place, text(result.head_sha)) !== head) return `它报的 head_sha 是 ${text(result.head_sha).slice(0, 12)}，${branch} 最新的是 ${head.slice(0, 12)}`;
  if (head === w.base) return "分支上没有新提交";
  const past = currentWorkers(s.tasks[task]).filter((x) => x.role === reviewer);
  if (past.some((x) => x.sha === head)) return `${head.slice(0, 12)} 已经评过，之后没有新提交`;
  // 换人接手的 brief 要写全验收点；漏了的话，漏掉的那几条就再也没人查
  const taskBrief = resolve(dir, row.brief ?? "");
  const points = existsSync(taskBrief) ? acceptanceItems(readFileSync(taskBrief, "utf8")).length : 0;
  const had = past.at(-1)?.acceptance?.length ?? 0;
  if (points < had) return `${taskBrief} 只有 ${points} 条验收点，上一轮评审核对的是 ${had} 条：补全再起`;
  if (w.mode !== "none") {
    const left = runAt(place, ["git", "-C", w.worktree, "status", "--porcelain"]);
    if (left.code !== 0 || left.out !== "") return `${w.worktree} 里有没提交的改动，或者读不了`;
  }
  return {
    task, from: w, role: reviewer, sha: head, branch, taskBrief, deviations: list(result.deviations).length, skipped: list(result.skipped).map(said), followups: list(result.followups).map(said), title: row.title ?? "",
    attempt: (s.tasks[task]?.workers.filter((x) => x.role === reviewer).length ?? 0) + 1,
    verify: loadPlan(s.repo, s.run).tasks.find((t) => t.id === task)?.verify ?? "",
  };
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function briefText(s: RunState, job: ReviewJob): string {
  const last = currentWorkers(s.tasks[job.task]).findLast((x) => x.role === job.role && x.sha !== undefined);
  const before = last ? `results/${resultName(job.task, last.role, last.attempt)}` : undefined;
  const dir = storeDir(s.repo, s.run);
  return [
    `GOAL        评审任务 ${job.task}「${job.title}」的提交 ${job.sha}`,
    "SCOPE       只读，不改任何文件",
    `CONTEXT     分支 ${job.branch}`,
    `            实现者的结果文件：${dir}/results/${resultName(job.task, job.from.role, job.from.attempt)}。它是自述，要自己核实；deviations 里的决定也要看合不合理，skipped 里跳过的要看影不影响验收点`,
    `            任务 brief：${job.taskBrief}。它的 VERIFY 栏写了哪条由谁跑、跑几次的，照它`,
    ...(before && existsSync(`${dir}/${before}`) ? [
      `            这是复审。上一轮评的是 ${last!.sha}，结果在 ${dir}/${before}`,
      `            先逐条核对上一轮的 blocker 和 major 修好没有，再看修复带进来的改动：git diff ${last!.sha} ${job.sha}`,
    ] : []),
    `VERIFY      ${job.verify || "按任务的验收点自己定要跑的命令"}`,
  ].join("\n") + "\n";
}

/**
 * 起评审，再把实现者的结果记成读过。先起后记：起不来的话那份结果还算没读，协调者照样会看到它，不会丢。
 */
export function startReview(s: RunState, job: ReviewJob): { readonly started: boolean; readonly line: string } {
  const dir = storeDir(s.repo, s.run);
  // 协调者事先写好了这一轮的评审 brief，就用它的
  const own = `${dir}/briefs/${job.task}-review-${job.attempt}.md`;
  const brief = existsSync(own) ? own : `${dir}/briefs/${job.task}-review-${job.attempt}-auto.md`;
  if (brief !== own) writeFileSync(brief, briefText(s, job));
  const orch = (...args: string[]) => orchChild(s.repo, ...args);
  const spawned = orch("spawn", s.run, job.task, job.role, "--sha", job.sha, "--task-brief", job.taskBrief, "--brief", brief, ...(job.from.machine ? ["--on", job.from.machine] : []));
  // 退出码不是 0 也可能已经起来了，只是任务没送到（卡在对话框、没确认送达）：账本里有它就算起了，orch wait 会接着报怎么补发
  const up = spawned.code === 0 || (loadState(s.repo, s.run).tasks[job.task]?.workers.some((x) => x.role === job.role && x.attempt === job.attempt) ?? false);
  if (!up) return { started: false, line: spawned.err || spawned.out };
  const read = orch("result", s.run, job.task, job.from.role);
  return { started: true, line: [
    `${job.task} 实现完了，评审 #${job.attempt} ${spawned.code === 0 ? "在评" : "起来了，但任务还没送到，要评的是"} ${job.sha.slice(0, 12)}（实现者的结果 results/${resultName(job.task, job.from.role, job.from.attempt)}${job.deviations > 0 ? `，它自己定了 ${job.deviations} 件事，见 deviations` : ""}）`,
    ...(read.code !== 0 ? [`但实现者的结果没记上账：${read.err}`] : []),
  ].join("；") + [
    ...job.skipped.map((x) => `\n    跳过了：${x}`),
    ...job.followups.map((x) => (x.startsWith("偶发") ? `\n    时红时绿的测试（现在就办，见 failure.md「测试时红时绿」）：${x}` : `\n    后续建议（范围外，抄进 followups.md）：${x}`)),
  ].join("") };
}
