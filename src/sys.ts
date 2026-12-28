import { Exit } from "./errors";

export interface Result {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

/**
 * 再起一个 bun 时的开头，和 bin/orch 第一行一致。bun 默认会读当前目录的 .env 和 bunfig.toml：那是项目自己的，
 * 混进来的话，验证命令看到的环境就和用户在终端里跑的不一样，bunfig 里的 preload 缺了东西还会让 orch 起不来。
 */
export const BUN: readonly string[] = [process.execPath, "--env-file=/dev/null", "--config=/dev/null"];

export function run(cmd: readonly string[], cwd?: string): Result {
  try {
    const p = Bun.spawnSync([...cmd], { cwd, stdout: "pipe", stderr: "pipe" });
    return { code: p.exitCode ?? 1, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
  } catch (e) {
    throw new Exit("COMMAND_FAILED", `运行不了 ${cmd[0]}：${e instanceof Error ? e.message : String(e)}。没装，或者不在 PATH 里；也可能是目录 ${cwd ?? "."} 不在了`);
  }
}

export function must(cmd: readonly string[], cwd?: string): string {
  const r = run(cmd, cwd);
  if (r.code !== 0) throw new Exit("COMMAND_FAILED", `命令失败（${r.code}）：${cmd.join(" ")}\n${r.err || r.out}`);
  return r.out;
}

export function json<T>(cmd: readonly string[], cwd?: string): T {
  const out = must(cmd, cwd);
  try {
    return JSON.parse(out) as T;
  } catch {
    throw new Exit("COMMAND_FAILED", `命令输出不是 JSON：${cmd.join(" ")}\n${out.slice(0, 500)}`);
  }
}
