// 命令行参数的解析。认不得的参数一律报错：悄悄忽略的话，拼错的 --dry-run 会让 orch clean 真的动手。

import { Exit } from "./errors";

/** 一个命令认哪些参数。 */
export interface ArgSpec {
  /** 最多几个位置参数 */
  readonly pos: number;
  /** 带值的选项，可以重复 */
  readonly opts?: readonly string[];
  /** 不带值的开关 */
  readonly bools?: readonly string[];
}

export interface Args {
  readonly pos: readonly string[];
  readonly opt: Readonly<Record<string, readonly string[]>>;
  readonly bool: ReadonlySet<string>;
}

function knownFlags(spec: ArgSpec): string {
  const all = [...(spec.opts ?? []), ...(spec.bools ?? [])].map((k) => `--${k}`);
  return all.length > 0 ? `这个命令只认：${all.join("、")}` : "这个命令不带 -- 参数";
}

export function parseArgs(args: readonly string[], spec: ArgSpec): Args {
  const pos: string[] = [];
  const opt: Record<string, string[]> = {};
  const bool = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) {
      if (pos.length >= spec.pos) throw new Exit("BAD_ARGS", `多出来的参数：${a}（含空格的值要加引号）`);
      pos.push(a);
      continue;
    }
    const key = a.slice(2);
    if (spec.bools?.includes(key)) { bool.add(key); continue; }
    if (!spec.opts?.includes(key)) throw new Exit("BAD_ARGS", `不认识的参数：${a}。${knownFlags(spec)}`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Exit("BAD_ARGS", `${a} 后面缺少值`);
    opt[key] = [...(opt[key] ?? []), value];
    i++;
  }
  return { pos, opt, bool };
}
