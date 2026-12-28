import { closeSync, openSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import type { Failure } from "./errors";
import { replaceFile } from "./lock";
import { snapshotAt } from "./snapshot";
import type { Snapshot } from "./state";
import { BUN, run } from "./sys";

// 跑一条命令，最多跑这么久。用法：bun limited.ts <秒数> <命令> [结果文件]。到点把它和它起的进程都停掉，退出码 124。
// 单独一个进程：orch verify、orch check 自己被打断了，这里照样到点就停，不会留下一条没人管的命令。
// 给了结果文件的，跑完把跑成什么样、那一刻目录是什么样写进去：起它的 orch 不在了，后来的也知道，不会拿后来的目录当数。

export const TIMED_OUT = 124;
const GRACE_MS = 3000;
/** 被信号停掉的，退出码是它加上信号的编号，和 sh 一样 */
const SIGNALED = 128;

/** 没过是哪一种、怎么了；过了的是空的。实现者看的报错、账本、给评审者的话，都用这一份。 */
export function failureOf(exitCode: number): Failure | undefined {
  if (exitCode === 0) return undefined;
  const red = `没过，退出码 ${exitCode}`;
  // 这三种是 sh 的规定。前面的可能已经跑过一些了，所以不说「没跑起来」
  if (exitCode === 127) return { code: "VERIFY_CANNOT_RUN", message: `${red}：有命令找不到` };
  if (exitCode === 126) return { code: "VERIFY_CANNOT_RUN", message: `${red}：有命令不能运行，多半是没有可执行权限` };
  const signal = Object.entries(constants.signals).find(([, n]) => n === exitCode - SIGNALED)?.[0];
  return { code: "VERIFY_FAILED", message: signal ? `${red}：被 ${signal} 停掉了` : red };
}
const timedOut = (minutes: number): Failure => ({ code: "VERIFY_TIMED_OUT", message: `跑了 ${minutes} 分钟没跑完，到时限停掉了，没有结论` });

export interface Ended {
  /** 过了的写 null，不是不写：缺了这一项的是读不懂的，不能当成过了 */
  readonly error: Failure | null;
  /** 刚跑完时目录的样子 */
  readonly after: Snapshot;
}

/** 在 dir 里跑一条命令，输出全写进日志，最多跑这么多分钟。过了的返回空。 */
export function runLogged(cmd: string, dir: string, minutes: number, log: string): Failure | undefined {
  const fd = openSync(log, "w");
  const seconds = minutes * 60;
  const began = Date.now();
  const p = Bun.spawnSync([...BUN, import.meta.path, String(seconds), cmd], { cwd: dir, stdout: fd, stderr: fd, stdin: "ignore" });
  closeSync(fd);
  // 命令自己也可能以 124 退出，没到点的不算
  if (p.exitCode === TIMED_OUT && Date.now() - began >= seconds * 1000) return timedOut(minutes);
  return failureOf(p.exitCode ?? 1);
}

/** 结果文件跟着日志走。 */
export const endFile = (log: string): string => `${log}.end`;

/** 在 dir 里开始跑一条命令，不等它，返回进程号。跑完了没有、跑成什么样看 endOf。 */
export function startLogged(cmd: string, dir: string, minutes: number, log: string): number {
  const fd = openSync(log, "w");
  const p = Bun.spawn([...BUN, import.meta.path, String(minutes * 60), cmd, endFile(log)], { cwd: dir, stdout: fd, stderr: fd, stdin: "ignore" });
  closeSync(fd);
  return p.pid;
}

/** 跑成什么样；没跑完、没跑完就被杀了、一起等的人刚收走，都是空的。 */
export function endOf(log: string): Ended | undefined {
  try {
    const ended = JSON.parse(readFileSync(endFile(log), "utf8")) as Ended;
    return ended.error === undefined ? undefined : ended;
  } catch {
    return undefined;
  }
}

/** 日志最后几行，缩进好，直接放进报错里。 */
export const tailOf = (log: string): readonly string[] => readFileSync(log, "utf8").trimEnd().split("\n").slice(-20).map((l) => `  ${l}`);

/** 一个进程和它下面的全部进程。只停最外面的 sh，里面的测试会继续跑。 */
export function treeOf(pid: number, table: string): readonly number[] {
  const rows = table.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 2);
  const below = (p: number): readonly number[] => rows.filter(([, parent]) => parent === p).flatMap(([child]) => [child!, ...below(child!)]);
  return [pid, ...below(pid)];
}

const stop = (pids: readonly number[], signal: NodeJS.Signals): void => pids.forEach((p) => {
  try { process.kill(p, signal); } catch { /* 已经退出了 */ }
});

/** 停掉一个进程和它下面的全部进程，给它们几秒收拾。 */
export function stopTree(pid: number): void {
  // 先记下有哪些：外面的一停，里面的就认不出是谁起的了。经 env 起：ps 不让用的地方只是没有输出，至少停得掉它自己
  const pids = treeOf(pid, run(["env", "ps", "-axo", "pid=,ppid="]).out);
  stop(pids, "SIGTERM");
  Bun.sleepSync(GRACE_MS);
  stop(pids, "SIGKILL");
}

if (import.meta.main) {
  const [seconds = "", cmd = "", end] = process.argv.slice(2);
  const dir = process.cwd();
  const say = (error: Failure | undefined) => { if (end) replaceFile(end, JSON.stringify({ error: error ?? null, after: snapshotAt({ repo: dir, home: "" }, dir) } satisfies Ended)); };
  const child = Bun.spawn(["sh", "-c", cmd], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const late = Symbol("late");
  const timer = Bun.sleep(Number(seconds) * 1000).then(() => late);
  if ((await Promise.race([child.exited, timer])) !== late) {
    const code = child.exitCode ?? SIGNALED + ((constants.signals as Record<string, number>)[child.signalCode ?? ""] ?? 0);
    say(failureOf(code));
    process.exit(code);
  }
  stopTree(child.pid);
  say(timedOut(Number(seconds) / 60));
  process.exit(TIMED_OUT);
}
