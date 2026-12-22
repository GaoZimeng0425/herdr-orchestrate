import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { RunMode } from "./mode";

export interface Worker {
  readonly role: string;
  readonly attempt: number;
  readonly address: string;
  readonly worktree: string;
  readonly mode: "branch" | "detached" | "none";
  readonly delivered: boolean;
  /** 起在另一台时的机器名；本机为空 */
  readonly machine?: string;
  /** 按评审校验的角色：这次要评的提交，全长 */
  readonly sha?: string;
  /** 起它时附上的验收点（任务 brief 的 ACCEPTANCE）。升级前起的 worker 没有这一项，它的结果内容就不查 */
  readonly acceptance?: readonly string[];
}

export interface TaskState {
  readonly title: string;
  readonly tab?: string;
  readonly workers: readonly Worker[];
}

export interface RunState {
  readonly run: string;
  readonly repo: string;
  readonly space: string;
  readonly coordinator: string;
  /** 旧账本没有这一项 */
  readonly mode?: RunMode;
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
  writeFileSync(statePath(s.repo, s.run), JSON.stringify(s, null, 2) + "\n");
}

export function withTask(s: RunState, id: string, task: TaskState): RunState {
  return { ...s, tasks: { ...s.tasks, [id]: task } };
}

export function withWorker(s: RunState, id: string, w: Worker): RunState {
  const t = s.tasks[id];
  const others = t.workers.filter((x) => x.address !== w.address);
  return withTask(s, id, { ...t, workers: [...others, w] });
}
