import { readiness, type TerminalInfo } from "./ready";
import { run } from "./sys";

/** 终端已经退出。查不到状态的不算：它可能还活着，当它退出了会有两个人做同一件事。 */
export function hasExited(address: string): boolean {
  const got = run(["hc", "get", "--json", address]);
  return got.code === 3 || (got.code === 0 && readiness(JSON.parse(got.out) as TerminalInfo) === "exited");
}
