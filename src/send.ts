import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import type { Config } from "./config";
import { Exit } from "./errors";
import { readiness, type TerminalInfo } from "./ready";
import type { Worker } from "./state";
import { run } from "./sys";

// 给在跑的 worker 发东西：内容写成 briefs/ 下的文件，消息只有一行。orch fix、orch tell、起 worker 时发任务都走这里。

/** hc 明确说没发的：找不到终端、卡在对话框、状态对不上、已经退出。别的失败都可能其实发到了。 */
const REFUSED = [3, 9, 10, 11];

export interface Sent {
  /** unsure：没有确认送达，可能收到了，不能直接重发 */
  readonly state: "sent" | "refused" | "unsure";
  readonly detail: string;
}

export function sendText(address: string, message: string): Sent {
  const r = run(["hc", "send", "--json", address, message]);
  const detail = r.err || r.out;
  if (r.code !== 0) return { state: REFUSED.includes(r.code) ? "refused" : "unsure", detail };
  try {
    return { state: (JSON.parse(r.out) as { started?: boolean }).started ? "sent" : "unsure", detail };
  } catch {
    return { state: "unsure", detail };
  }
}

/** 发之前看它还在不在、能不能收消息。again 是处理完要重跑的命令；gone 是它不在了怎么办。 */
export function checkAlive(w: Worker, again: string, gone: string): void {
  const got = run(["hc", "get", "--json", w.address]);
  if (got.code !== 0 && got.code !== 3) throw new Exit("WORKER_STATE_UNKNOWN", `查不到 ${w.address} 的状态，没有发，不要当它退出了：${got.err || got.out}`);
  const state = got.code === 3 ? "exited" : readiness(JSON.parse(got.out) as TerminalInfo);
  if (state === "exited") throw new Exit("WORKER_EXITED", `${w.address} 已经退出，没有发。${gone}`);
  const screen = () => `\n--- 屏幕 ---\n${run(["hc", "read", "--lines", "0", w.address]).out}`;
  if (state === "blocked") throw new Exit("WORKER_BLOCKED", `${w.address} 卡在对话框或提问上，没有发。处理完再运行一次 ${again}${screen()}`);
  if (state === "error") throw new Exit("WORKER_ERROR", `${w.address} 出错了，没有发。看清原因，能恢复就处理完再运行一次 ${again}；不能恢复的，${gone}${screen()}`);
}

/** 写成 briefs/<task>-<kind><n>.md。上一份内容一样（上次没发成）就接着用它。 */
export function writeNumbered(dir: string, task: string, kind: "fix" | "note", body: string): string {
  const prefix = `${task}-${kind}`;
  const last = Math.max(0, ...readdirSync(`${dir}/briefs`).filter((f) => f.startsWith(prefix) && f.endsWith(".md")).map((f) => Number(f.slice(prefix.length, -3)) || 0));
  const path = (n: number) => `${dir}/briefs/${prefix}${n}.md`;
  if (last > 0 && readFileSync(path(last), "utf8") === body) return path(last);
  // wx：并行发的撞了号，就往后挪一个，不盖掉别人的
  for (let n = last + 1; ; n++) {
    try {
      writeFileSync(path(n), body, { flag: "wx" });
      return path(n);
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
    }
  }
}

/** worker 可能压缩过上下文，追加的文件末尾都带上常驻指令。 */
export const standingPart = (dir: string): string => `## STANDING（常驻指令）\n\n${readFileSync(`${dir}/standing.md`, "utf8").trim()}`;

/** 协调者机器在 worker 那台的名字；同一台没有。 */
export const viaOf = (cfg: Config, w: Worker): string | undefined => (w.machine ? cfg.machines[w.machine]?.coordinator : undefined);

/** 消息里怎么说文件在哪：worker 在另一台时要告诉它怎么读。 */
export const whereIs = (file: string, via: string | undefined): string => (via ? `协调者机器上的 ${file}（hc file read --on ${via} ${file}）` : file);
