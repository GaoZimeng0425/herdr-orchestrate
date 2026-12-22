export type Readiness = "ready" | "blocked" | "error" | "exited" | "booting";

export interface AgentStatus {
  readonly app?: string | null;
  readonly state?: string | null;
}

export interface TerminalInfo {
  readonly state?: string;
  readonly status?: AgentStatus;
}

export function readiness(t: TerminalInfo): Readiness {
  if (t.state === "finished") return "exited";
  switch (t.status?.state) {
    // done：答完一轮停下来了，和 idle 一样能收消息
    case "idle":
    case "done":
      return "ready";
    case "blocked":
      return "blocked";
    case "error":
      return "error";
    default:
      return "booting";
  }
}

/** 起 worker 时打进它环境里的标记。orch 见到它就拒绝运行：worker 不向下派工。 */
export const WORKER_MARK = "ORCH_WORKER";

export function launchArgv(shell: string, command: string): readonly string[] {
  return [shell, "-lic", `${WORKER_MARK}=1 exec ${command}`];
}

/** 在 worker（或它起的子 agent）里运行时返回拒绝的理由；协调者自己的终端里没有这个标记。 */
export function workerRefusal(env: Record<string, string | undefined>): string | undefined {
  if (!env[WORKER_MARK]) return undefined;
  return `当前终端是被编排起的 worker（环境变量 ${WORKER_MARK}=1）。worker 不向下派工：只完成自己的任务，按 REPORT 段写结果文件、发一行回报。`;
}
