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
    case "idle":
      return "ready";
    case "blocked":
      return "blocked";
    case "error":
      return "error";
    default:
      return "booting";
  }
}

export function launchArgv(shell: string, command: string): readonly string[] {
  return [shell, "-lic", `exec ${command}`];
}
