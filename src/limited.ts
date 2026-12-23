import { run } from "./sys";

// 跑一条命令，最多跑这么久。用法：bun limited.ts <秒数> <命令>。到点把它和它起的进程都停掉，退出码 124。
// 单独一个进程：orch verify 自己被打断了，这里照样到点就停，不会留下一条没人管的命令。

export const TIMED_OUT = 124;
const GRACE_MS = 3000;

/** 一个进程和它下面的全部进程。只停最外面的 sh，里面的测试会继续跑。 */
export function treeOf(pid: number, table: string): readonly number[] {
  const rows = table.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 2);
  const below = (p: number): readonly number[] => rows.filter(([, parent]) => parent === p).flatMap(([child]) => [child!, ...below(child!)]);
  return [pid, ...below(pid)];
}

const stop = (pids: readonly number[], signal: NodeJS.Signals): void => pids.forEach((p) => {
  try { process.kill(p, signal); } catch { /* 已经退出了 */ }
});

if (import.meta.main) {
  const [seconds = "", cmd = ""] = process.argv.slice(2);
  const child = Bun.spawn(["sh", "-c", cmd], { stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const table = () => run(["ps", "-axo", "pid=,ppid="]).out;
  const late = Symbol("late");
  const timer = Bun.sleep(Number(seconds) * 1000).then(() => late);
  if ((await Promise.race([child.exited, timer])) !== late) process.exit(child.exitCode ?? 1);
  // 先记下有哪些：外面的一停，里面的就认不出是谁起的了
  const pids = treeOf(child.pid, table());
  stop(pids, "SIGTERM");
  await Bun.sleep(GRACE_MS);
  stop(pids, "SIGKILL");
  process.exit(TIMED_OUT);
}
