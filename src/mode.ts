import type { Landing } from "./config";

/** 编排级别：只决定人参与多少，与 worker、协调者的 Claude Code 权限模式无关。 */
export const RUN_MODES = ["plan", "auto", "bypass"] as const;
export type RunMode = (typeof RUN_MODES)[number];

export function parseRunMode(value: string): RunMode {
  if (!RUN_MODES.includes(value as RunMode)) throw new Error(`级别只能是 ${RUN_MODES.join(" / ")}，现在是 ${JSON.stringify(value)}`);
  return value as RunMode;
}

/** plan 只交分支、由用户合并；bypass 评审通过就合并；auto 按配置（用户在定框时授权了 full 就写进 .orch.toml 或口头记进 standing.md）。 */
export function landingFor(mode: RunMode, configured: Landing): Landing {
  if (mode === "plan") return "stack";
  if (mode === "bypass") return "full";
  return configured;
}

/** 命令行 > 账本里已有的 > 配置默认。都没有时返回 undefined：协调者要先问用户。 */
export function pickRunMode(flag: string | undefined, previous: RunMode | undefined, configured: RunMode | undefined): RunMode | undefined {
  if (flag !== undefined) return parseRunMode(flag);
  return previous ?? configured;
}
