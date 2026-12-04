export interface Result {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

export function run(cmd: readonly string[], cwd?: string): Result {
  const p = Bun.spawnSync([...cmd], { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
}

export function must(cmd: readonly string[], cwd?: string): string {
  const r = run(cmd, cwd);
  if (r.code !== 0) throw new Error(`命令失败（${r.code}）：${cmd.join(" ")}\n${r.err || r.out}`);
  return r.out;
}

export function json<T>(cmd: readonly string[], cwd?: string): T {
  const out = must(cmd, cwd);
  try {
    return JSON.parse(out) as T;
  } catch {
    throw new Error(`命令输出不是 JSON：${cmd.join(" ")}\n${out.slice(0, 500)}`);
  }
}
