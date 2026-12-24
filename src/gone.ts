import { readiness, type TerminalInfo } from "./ready";
import { run } from "./sys";

const look = (address: string) => {
  const got = run(["hc", "get", "--json", address]);
  return { code: got.code, now: got.code === 0 ? readiness(JSON.parse(got.out) as TerminalInfo) : undefined };
};

/** 终端已经退出。查不到状态的不算：它可能还活着，当它退出了会有两个人做同一件事。 */
export function hasExited(address: string): boolean {
  const { code, now } = look(address);
  return code === 3 || now === "exited";
}

/** 正在干活：没停下来，也没卡住、出错、退出。查不到状态的不算。 */
export const isWorking = (address: string): boolean => look(address).now === "booting";
