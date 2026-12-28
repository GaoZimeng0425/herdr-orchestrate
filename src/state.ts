import { existsSync, mkdirSync, readFileSync } from "node:fs";
import type { CommandAnswer } from "./asks";
import type { DesignState } from "./design";
import { Exit, type Failure } from "./errors";
import { replaceFile, withLock } from "./lock";
import type { RunMode } from "./mode";
import type { Proc } from "./proc";

/** 目录在某一刻的样子，见 snapshot.ts：HEAD 和没提交的改动清单。 */
export interface Snapshot {
  readonly head: string;
  /** git status --porcelain 的每一行，原样保存 */
  readonly dirty: readonly string[];
}

export interface Worker {
  readonly role: string;
  readonly attempt: number;
  readonly address: string;
  readonly worktree: string;
  /** task：和改这个任务的人共用一个目录 */
  readonly mode: "branch" | "task" | "detached" | "none";
  readonly delivered: boolean;
  /** 起在另一台时的机器名；本机为空 */
  readonly machine?: string;
  /** 只读角色（roles.toml 的 read_only）起跑时的目录快照 */
  readonly snapshot?: Snapshot;
  /** 按评审校验的角色：这次要评的提交，全长 */
  readonly sha?: string;
  /** 这个任务自己的改动从哪个提交算起：建分支那一刻的 HEAD。评审只看它之后的。不是 orch 建的分支就没有 */
  readonly base?: string;
  /** 起点里没带上、交代给 worker 自己合进来的（明写了 --base 时）。评审时这些不算它的改动 */
  readonly apart?: readonly { readonly name: string; readonly sha: string }[];
  /** 被评提交的 tree；orch result 靠它认出「修了又绕回原样」 */
  readonly tree?: string;
  /** 起它时附上的验收点（任务 brief 的 ACCEPTANCE）。升级前起的 worker 没有这一项，它的结果内容就不查 */
  readonly acceptance?: readonly string[];
  /** orch result 上次记过账的那份结果：内容的指纹，和当时的结论。同一份再读不重复记 */
  readonly recorded?: { readonly hash: string; readonly conclusion?: string; /** 它自己报了失败 */ readonly failed?: boolean; /** 它停下来问了，在等答复 */ readonly blocked?: boolean; /** 要修的被协调者驳回了（orch accept），以后发修复不再带上 */ readonly waived?: boolean };
  /** 成功了不发消息，只写结果文件：orch wait 自己会看到并起评审，发消息只会白叫醒协调者一次 */
  readonly quiet?: boolean;
  /** 活干完了，终端已经关掉，见 close.ts */
  readonly closed?: boolean;
  /** 欠着一份结果：从什么时候起（起了它，或者给它发了修复）。交上来、读过了就没有。orch wait 靠它认出「停了却没交」 */
  readonly owes?: number;
  /** 协调者换了终端时它还欠着结果：之后退出多半是跟着原来的终端一起结束的，不算它失败 */
  readonly cut?: boolean;
  /** orch wait 上次为它的什么情况叫醒过协调者；同一件事不叫第二次 */
  readonly told?: string;
  /** 发指令时已经摆在那儿的结果（指纹）：看过了，等的是改写以后的 */
  readonly ignored?: string;
  /** 任务发过一次，但 hc 没确认送达：可能收到了 */
  readonly unsure?: boolean;
  /** 给它发过的修复：哪份文件，里面是哪几份评审（地址:结果的指纹）的条目 */
  readonly fixes?: readonly { readonly file: string; readonly of: readonly string[]; /** 带的补充说明（指纹） */ readonly note?: string }[];
  /** 起它时用的 brief 和额外的 skill，orch deliver 补发时用 */
  readonly brief?: string;
  readonly skills?: readonly string[];
}

/** 一个正在跑的 orch spawn 占的位置。进程不在了就作废，见 gate.ts。 */
export interface Start {
  readonly task: string;
  readonly role: string;
  readonly machine?: string;
  /** 来帮忙的只读角色：不占名额，只防同一个被起两次 */
  readonly helper?: boolean;
  readonly pid: number;
  readonly at: number;
}

/** orch check 在任务自己的目录里跑过一次计划里的 verify。 */
export interface Check {
  /** 在哪个提交上跑的：换了提交就不算数 */
  readonly sha: string;
  readonly cmd: string;
  readonly log: string;
  /** 最多让它跑这么多分钟。旧账本没记 */
  readonly minutes?: number;
  readonly passed: boolean;
  /** 没过的是哪一种、怎么了。旧账本没记，见 failureIn */
  readonly error?: Failure;
}

/** 正在跑的 orch check：跑命令的那个进程，和它跑的是什么。运行 orch check 的人先被杀了，命令还会接着跑完，再来的照这个接着等。 */
export interface Checking extends Proc, Omit<Check, "passed" | "error"> {
  readonly dir: string;
  /** 再怎么也该停了的时刻。认不准进程的时候（started 是空的）靠它不死等 */
  readonly until: number;
}

export type Decision = { readonly file: string } | { readonly text: string };

export interface TaskState {
  readonly title: string;
  readonly tab?: string;
  readonly workers: readonly Worker[];
  /** 协调者给这个任务补充过、驳回过、答复过的：一个文件，或一行话。评审者要知道，不然会照旧标准再报一遍 */
  readonly decisions?: readonly Decision[];
  /** 每次跑都记，没过的也记：同一个提交上先红后绿，评审者要知道 */
  readonly checks?: readonly Check[];
  readonly checking?: Checking;
  /** 从什么时候起占着名额和文件。撞上了，后来的等先来的：最早的那个总能往前走，不会互相等死 */
  readonly since?: number;
  /** 用户重开过的任务：重开时每个角色起到了第几个。评审轮数、失败都从这之后算 */
  readonly reopened?: Readonly<Record<string, number>>;
}

/** 每个角色最近起的那个。 */
export const latestOf = (workers: readonly Worker[]): readonly Worker[] => workers.filter((w) => !workers.some((x) => x.role === w.role && x.attempt > w.attempt));

/** 重开之后起的 worker；没重开过就是全部。 */
export function currentWorkers(t: TaskState | undefined): readonly Worker[] {
  return (t?.workers ?? []).filter((w) => w.attempt > (t?.reopened?.[w.role] ?? 0));
}

/** 整体验证：所有做完的任务合到一起的那个分支，和在它上面跑过的命令，见 cmd-verify.ts。 */
export interface FinalState {
  /** 合了哪些提交、setup 是什么；一样就不用重新合 */
  readonly inputs: readonly string[];
  /** 合出来的提交；空的是还没合成 */
  readonly sha: string;
  /** 正在合。合到一半被打断就会留着它：里面只有 orch 的半成品，可以直接撤掉 */
  readonly merging?: boolean;
  /** 哪个任务的分支里都没有的主线提交，修复任务要先合进来 */
  readonly main?: string;
  readonly branch: string;
  readonly worktree: string;
  /** 在这个目录里跑过、通过了的命令。没跑完的、没过的不记，下次接着跑 */
  readonly passed: readonly string[];
  /** 上一条命令跑完时目录的样子：命令自己留下的不算别人改的 */
  readonly left?: Snapshot & { /** 没提交的内容的指纹：同一个文件又被人改了，清单看不出来 */ readonly content: string };
}

export interface RunState {
  readonly run: string;
  readonly repo: string;
  readonly space: string;
  readonly coordinator: string;
  /** 这轮编排开始时主线的提交：在它里面就有的问题才是「原来就有」，之后的是这轮带来的。旧账本没有这一项 */
  readonly start?: string;
  /** 旧账本没有这一项 */
  readonly mode?: RunMode;
  /** 项目 .orch.toml 想换启动命令时，用户的答复。没有这一项就是没问过 */
  readonly projectCommand?: CommandAnswer;
  /** 用户参与技术方案的程度，和方案定没定。加这项之前建的账本没有，不拦 */
  readonly design?: DesignState;
  /** false：orch init 之后还没 orch plan，不起 worker；true：计划校验过了。旧账本没有这一项，不要求计划 */
  readonly planned?: boolean;
  /** true：units.tsv 的状态和 ledger.tsv 由 orch 记。旧账本没有这一项，照旧由协调者手工记 */
  readonly tracked?: boolean;
  /** 过了闸门、还没记成在跑的 */
  readonly starting?: readonly Start[];
  readonly final?: FinalState;
  /** 正在跑的 orch verify。进程不在了就作废 */
  readonly verifying?: Proc;
  readonly tasks: Readonly<Record<string, TaskState>>;
}

export const storeDir = (repo: string, run: string) => `${repo}/.orch/${run}`;
const statePath = (repo: string, run: string) => `${storeDir(repo, run)}/run.json`;

export function loadState(repo: string, run: string): RunState {
  const p = statePath(repo, run);
  if (!existsSync(p)) throw new Exit("NO_RUN", `没有找到编排 ${run}：先运行 orch init ${run}`);
  try {
    return JSON.parse(readFileSync(p, "utf8")) as RunState;
  } catch (e) {
    throw new Exit("LEDGER_BROKEN", `账本 ${p} 读不懂：${e instanceof Error ? e.message : String(e)}。它只由 orch 写，看看是谁改过；修不好就告诉用户`);
  }
}

export function saveState(s: RunState): void {
  mkdirSync(storeDir(s.repo, s.run), { recursive: true });
  replaceFile(statePath(s.repo, s.run), JSON.stringify(s, null, 2) + "\n");
}

/** 改 run.json 都走这里：拿着锁重新读一遍再改，不拿先前读到的旧样子写回去。 */
export function updateState(repo: string, run: string, change: (s: RunState) => RunState): RunState {
  return withLock(storeDir(repo, run), () => {
    const next = change(loadState(repo, run));
    saveState(next);
    return next;
  });
}

/** 刚给它发了要做的：从现在起又欠一份结果，之前问的、叫醒过的都翻篇。 */
export function owing(w: Worker): Worker {
  const { told: _, cut: ___, recorded, ...rest } = w;
  const { blocked: __, ...kept } = recorded ?? { hash: "" };
  return { ...rest, ...(recorded ? { recorded: kept } : {}), owes: Date.now() };
}

export function withTask(s: RunState, id: string, task: TaskState): RunState {
  return { ...s, tasks: { ...s.tasks, [id]: task } };
}

export function withWorker(s: RunState, id: string, w: Worker): RunState {
  const t = s.tasks[id];
  const known = t.workers.some((x) => x.address === w.address);
  return withTask(s, id, { ...t, workers: known ? t.workers.map((x) => (x.address === w.address ? w : x)) : [...t.workers, w] });
}

/** 记一条协调者的决定；一样的不重复记。 */
export function withDecision(s: RunState, id: string, d: Decision): RunState {
  const t = s.tasks[id];
  const had = t?.decisions ?? [];
  return !t || had.some((x) => JSON.stringify(x) === JSON.stringify(d)) ? s : withTask(s, id, { ...t, decisions: [...had, d] });
}
