/**
 * orch 会报的每一种错：code 说是哪一种，对应的数字是退出码。
 * 报错打出来是 `orch <命令>: [CODE] 具体是哪个、下一步做什么`。同一种错在哪个命令里报都用同一个 code；
 * 要让人分得清的，就是两个 code，不在 message 里猜。
 */
export const CODES = {
  // 命令写得不对，什么也没做
  /** 参数缺了、多了、拼错了，或者取值不对 */
  BAD_ARGS: 64,
  /** 有事要先问用户 */
  ASK_USER_FIRST: 64,

  // 配置和环境
  BAD_CONFIG: 1,
  UNKNOWN_ROLE: 1,
  UNKNOWN_MACHINE: 1,
  /** orch config 逐台核对出来的问题 */
  BAD_MACHINE: 1,
  SKILL_NOT_FOUND: 1,
  /** 参数里写的文件不在 */
  FILE_NOT_FOUND: 1,
  /** 在 Herdr 里找不到协调者的终端 */
  SPACE_NOT_FOUND: 1,
  /** 项目想换启动命令，用户还没看过这一条 */
  COMMAND_NOT_APPROVED: 1,
  /** git、hc、herdr-app 这些命令失败了 */
  COMMAND_FAILED: 1,
  /** 在 worker 里运行了只有协调者能用的命令 */
  IN_WORKER: 5,
  /** 没预料到的错，是 orch 自己的毛病 */
  INTERNAL: 1,

  // 账本
  NO_RUN: 1,
  /** 账本是升级前建的，这个命令用不了 */
  OLD_LEDGER: 1,
  /** run.json 读不懂 */
  LEDGER_BROKEN: 1,
  /** 账本提交进了仓库 */
  LEDGER_COMMITTED: 1,
  /** 另一个 orch 命令一直占着账本 */
  LEDGER_LOCKED: 1,
  /** 做到一半，账本、计划或主线被别的命令改了 */
  CHANGED_MEANWHILE: 1,
  /** worker 起来了但没记进账本，已经关掉 */
  NOT_RECORDED: 1,

  // 计划和技术方案
  NO_PLAN: 1,
  BAD_PLAN: 1,
  /** 任务 id 用了留给整体验证的名字 */
  RESERVED_TASK_ID: 1,
  /** 计划里有还没登记的任务，要跑 orch plan */
  PLAN_NOT_REGISTERED: 1,
  TASK_NOT_IN_PLAN: 1,
  BAD_DESIGN: 1,
  DESIGN_NOT_SETTLED: 1,
  /** 这个编排没有定方案这一步 */
  DESIGN_NOT_USED: 1,

  // 任务现在不能这么做
  NO_TASK: 1,
  /** 任务现在的状态不能做这件事 */
  WRONG_STATE: 1,
  /** 已经熔断或放弃 */
  TASK_CLOSED: 1,
  DEPS_NOT_READY: 1,
  /** 在跑的任务在改同一批文件 */
  FILES_BUSY: 1,
  /** max_parallel 满了 */
  NO_SLOT: 1,
  /** 失败到了 max_attempts */
  ATTEMPT_LIMIT: 1,
  /** 另一个命令刚起过 */
  ALREADY_STARTED: 1,
  /** standing.md 顶上写着 STOP */
  STOPPED: 1,
  /** 窗口里还没有这个任务的 tab */
  NO_TAB: 1,

  // brief 和要评的提交
  /** 有没提交的改动 */
  UNCOMMITTED: 1,
  COMMIT_NOT_FOUND: 1,
  /** 任务 brief 里切不出验收点 */
  NO_ACCEPTANCE: 1,
  /** brief 里自己写了结果文件路径 */
  RESULT_PATH_IN_BRIEF: 1,

  // 目录
  DIR_EXISTS: 1,
  /** 目录在别的提交上 */
  DIR_AT_OTHER_COMMIT: 1,
  /** 有人在这个目录里评审 */
  UNDER_REVIEW: 1,
  /** 实现者还在这个目录里干活 */
  WORKER_BUSY: 1,
  /** 只读的角色改了目录 */
  READONLY_DIR_CHANGED: 4,
  /** 只读角色的目录读不了，没法核对 */
  READONLY_DIR_UNREADABLE: 4,

  // worker 和消息
  NO_WORKER: 1,
  OTHER_MACHINE: 1,
  /** 停在对话框或提问上 */
  WORKER_BLOCKED: 2,
  WORKER_ERROR: 3,
  WORKER_EXITED: 3,
  /** 起来了，到时限还没就绪 */
  WORKER_NOT_READY: 3,
  /** 查不到状态，不等于退出了 */
  WORKER_STATE_UNKNOWN: 3,
  /** 任务还没送达 */
  NOT_DELIVERED: 1,
  ALREADY_SENT: 1,
  /** 确定没发出去 */
  NOT_SENT: 3,
  /** 可能收到了，不能直接重发 */
  SEND_UNCONFIRMED: 3,

  // 结果和评审
  RESULT_MISSING: 1,
  /** 结果写到了 worker 自己那台 */
  RESULT_ON_OTHER_MACHINE: 1,
  RESULT_BAD_FORMAT: 1,
  /** 记账以后结果文件又变了 */
  RESULT_CHANGED: 1,
  /** 评审漏了验收点或证据 */
  REVIEW_INCOMPLETE: 1,
  REVIEW_WRONG_COMMIT: 1,
  /** 评审以后又有新提交 */
  REVIEW_STALE: 1,
  /** 还没有评审结论 */
  NO_VERDICT: 1,
  NOTHING_TO_FIX: 1,
  /** 修来修去没有进展 */
  FIX_LOOP: 6,
  /** 评审到了 max_review_rounds */
  REVIEW_LIMIT: 6,
  /** 同一个 worker 修得够多了，换人 */
  FIX_LIMIT: 6,

  // 跑 verify（orch check、orch verify）
  /** 跑完了，没过 */
  VERIFY_FAILED: 1,
  /** 到了 verify_minutes 还没跑完，没有结论 */
  VERIFY_TIMED_OUT: 1,
  /** 没过，因为里面有命令找不到或不能运行 */
  VERIFY_CANNOT_RUN: 1,
  SETUP_FAILED: 1,
  /** verify 自己提交了东西 */
  VERIFY_COMMITTED: 1,
  VERIFY_RUNNING: 1,
  CHECK_RUNNING: 1,
  /** 计划里没给这个任务写 verify */
  NO_VERIFY: 1,
  /** 不是在 worker 自己的 worktree 里 */
  NOT_IN_WORKTREE: 1,
  /** 没跑完就被停掉了 */
  CHECK_INTERRUPTED: 1,
  /** 同一个提交上整条没过的次数够多了，不再跑 */
  CHECK_LIMIT: 1,
  /** 跑的时候目录变了，不算数 */
  DIR_CHANGED: 1,

  // 合到一起
  TASKS_UNFINISHED: 1,
  NOTHING_TO_VERIFY: 1,
  MERGE_CONFLICT: 1,
  /** 没有冲突，但 git 没提交成，多半是钩子拦的 */
  MERGE_REFUSED: 1,
  /** 整体验证要修的，得写成新任务 */
  FINAL_NEEDS_FIX_TASK: 1,
  /** 合好的目录里有别人的东西 */
  FOREIGN_FILES: 1,
  BRANCH_IN_USE: 1,
  /** 分支不是 orch 上次合出来的样子 */
  FINAL_BRANCH_CHANGED: 1,
} as const satisfies Record<string, number>;

export type Code = keyof typeof CODES;

/** 出了什么事：哪一种，具体怎么了。报错、账本里记的没过，都是这个样子。 */
export interface Failure {
  readonly code: Code;
  readonly message: string;
}

/** 停下来，把这个错报给运行命令的人。 */
export class Exit extends Error implements Failure {
  constructor(readonly code: Code, message: string) {
    super(message);
  }
}

export const describeFailure = (f: Failure): string => `[${f.code}] ${f.message}`;

/** 抓到的错说成一句话；不是 orch 自己报的，就是没预料到的。 */
export const describeError = (e: unknown): string =>
  describeFailure(e instanceof Exit ? e : { code: "INTERNAL", message: e instanceof Error ? e.message : String(e) });

export const exitOf = (e: unknown): number => CODES[e instanceof Exit ? e.code : "INTERNAL"];

/** 另一个 orch 命令报的是哪一种错。认不出来是空的。 */
export function codeIn(text: string): Code | undefined {
  const code = /^orch(?: \w+)?: \[([A-Z_]+)\]/m.exec(text)?.[1];
  return code !== undefined && code in CODES ? (code as Code) : undefined;
}
