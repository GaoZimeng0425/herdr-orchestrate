import { basename } from "node:path";
import { resolveRole, type Config } from "./config";
import { isReview } from "./context";

/** 启动命令用的是哪个 agent：去掉前面的环境变量，取程序名。 */
const agentOf = (command: string): string => basename(command.trim().split(/\s+/).find((word) => !/^\w+=/.test(word)) ?? "");

/** 配置没有错，但值得用户知道的。只提一句，不拦。 */
export function hintsFor(cfg: Config): readonly string[] {
  const agents = Object.keys(cfg.roles).map((name) => ({ name, role: cfg.roles[name]!, agent: agentOf(resolveRole(cfg, name).command) }));
  const writers = new Set(agents.filter((a) => !a.role.read_only && !isReview(a.role)).map((a) => a.agent));
  return agents.filter((a) => isReview(a.role) && writers.has(a.agent))
    .map((a) => `写代码的和评审的用的是同一个 agent（${a.agent}），一边看漏的另一边也容易看漏。建议给评审换一个：改 roles.toml 里 [${a.name}] 的 command。不换也能用`);
}
