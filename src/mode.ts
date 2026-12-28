import type { Landing } from "./config";
import { Exit } from "./errors";

/** 编排级别：只决定人参与多少，与 worker、协调者的 Claude Code 权限模式无关。 */
export const RUN_MODES = ["plan", "auto", "bypass"] as const;
export type RunMode = (typeof RUN_MODES)[number];

export function parseRunMode(value: string): RunMode {
  if (!RUN_MODES.includes(value as RunMode)) throw new Exit("BAD_ARGS", `级别只能是 ${RUN_MODES.join(" / ")}，现在是 ${JSON.stringify(value)}`);
  return value as RunMode;
}

/** plan 只交分支、由用户合并；bypass 评审通过就合并；auto 按配置。配置只来自全局 roles.toml（项目 .orch.toml 只能写 stack）；用户在定框时授权了 full 而配置是 stack 的，记进 standing.md。 */
export function landingFor(mode: RunMode, configured: Landing): Landing {
  if (mode === "plan") return "stack";
  if (mode === "bypass") return "full";
  return configured;
}

/** 级别从哪来。命令行和账本是用户这一侧的；配置默认只可能来自全局 roles.toml（项目 .orch.toml 写的只是建议，见 asks.ts）。 */
export type ModeSource = "flag" | "ledger" | "config";

/** 命令行 > 账本里已有的 > 配置默认，连同它从哪来。都没有时返回 undefined：协调者要先问用户。 */
export function pickRunMode(flag: string | undefined, previous: RunMode | undefined, configured: RunMode | undefined): { readonly mode: RunMode; readonly source: ModeSource } | undefined {
  if (flag !== undefined) return { mode: parseRunMode(flag), source: "flag" };
  if (previous !== undefined) return { mode: previous, source: "ledger" };
  if (configured !== undefined) return { mode: configured, source: "config" };
  return undefined;
}
