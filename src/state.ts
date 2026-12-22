import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { replaceFile, withLock } from "./lock";
import type { RunMode } from "./mode";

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
  readonly mode: "branch" | "detached" | "none";
  readonly delivered: boolean;
  /** 起在另一台时的机器名；本机为空 */
  readonly machine?: string;
  /** 只读角色（roles.toml 的 read_only）起跑时的目录快照 */
  readonly snapshot?: Snapshot;
  /** 按评审校验的角色：这次要评的提交，全长 */
  readonly sha?: string;
  /** 被评提交的 tree；orch result 靠它认出「修了又绕回原样」 */
  readonly tree?: string;
  /** 起它时附上的验收点（任务 brief 的 ACCEPTANCE）。升级前起的 worker 没有这一项，它的结果内容就不查 */
  readonly acceptance?: readonly string[];
  /** orch result 上次记过账的那份结果：内容的指纹，和当时的结论。同一份再读不重复记 */
  readonly recorded?: { readonly hash: string; readonly conclusion?: string; /** 它自己报了失败 */ readonly failed?: boolean };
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

export interface TaskState {
  readonly title: string;
  readonly tab?: string;
  readonly workers: readonly Worker[];
  /** 从什么时候起占着名额和文件。撞上了，后来的等先来的：最早的那个总能往前走，不会互相等死 */
  readonly since?: number;
  /** 用户重开过的任务：重开时每个角色起到了第几个。评审轮数、失败都从这之后算 */
  readonly reopened?: Readonly<Record<string, number>>;
}

/** 重开之后起的 worker；没重开过就是全部。 */
export function currentWorkers(t: TaskState | undefined): readonly Worker[] {
  return (t?.workers ?? []).filter((w) => w.attempt > (t?.reopened?.[w.role] ?? 0));
}

export interface RunState {
  readonly run: string;
  readonly repo: string;
  readonly space: string;
  readonly coordinator: string;
  /** 旧账本没有这一项 */
  readonly mode?: RunMode;
  /** false：orch init 之后还没 orch plan，不起 worker；true：计划校验过了。旧账本没有这一项，不要求计划 */
  readonly planned?: boolean;
  /** true：units.tsv 的状态和 ledger.tsv 由 orch 记。旧账本没有这一项，照旧由协调者手工记 */
  readonly tracked?: boolean;
  /** 过了闸门、还没记成在跑的 */
  readonly starting?: readonly Start[];
  readonly tasks: Readonly<Record<string, TaskState>>;
}

export const storeDir = (repo: string, run: string) => `${repo}/.orch/${run}`;
const statePath = (repo: string, run: string) => `${storeDir(repo, run)}/run.json`;

export function loadState(repo: string, run: string): RunState {
  const p = statePath(repo, run);
  if (!existsSync(p)) throw new Error(`没有找到编排 ${run}：先运行 orch init ${run}`);
  return JSON.parse(readFileSync(p, "utf8")) as RunState;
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

export function withTask(s: RunState, id: string, task: TaskState): RunState {
  return { ...s, tasks: { ...s.tasks, [id]: task } };
}

export function withWorker(s: RunState, id: string, w: Worker): RunState {
  const t = s.tasks[id];
  const others = t.workers.filter((x) => x.address !== w.address);
  return withTask(s, id, { ...t, workers: [...others, w] });
}
