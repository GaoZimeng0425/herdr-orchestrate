import { run } from "./sys";

// 认一个进程还在不在。进程号会被别的程序捡去用，所以连启动时间一起记。

export interface Proc {
  readonly pid: number;
  readonly started: string;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

/** 语言和时区固定住，在哪个终端里查都一样。 */
const ps = (pid: number, what: string): string => run(["env", "LC_ALL=C", "TZ=UTC", "ps", "-o", what, "-p", String(pid)]).out.trim();

/** 进程的启动时间；进程不在了、或者 ps 用不了，就是空的。 */
export const startOf = (pid: number): string => ps(pid, "lstart=");

/** 还在跑。自己起的退出了、还没收走的（状态是 Z）查得到启动时间，不算在跑。 */
export const stillRuns = (p: Proc): boolean => alive(p.pid) && startOf(p.pid) === p.started && !ps(p.pid, "stat=").startsWith("Z");
