import type { CommandAsk, Config } from "./config";
import { withProjectCommands } from "./config";
import { loadConfig } from "./context";
import { Exit } from "./errors";
import type { ModeSource } from "./mode";
import type { RunState } from "./state";
import { run } from "./sys";

// 项目 .orch.toml 想要、但只有用户能定的（级别、启动命令）：没问过就拦下来，问过的照答复办。

type Command = Pick<CommandAsk, "role" | "command">;

/** 用户对项目启动命令的答复。连真正执行的命令一起记：项目后来又改了的，那一条没人看过，要重新问。 */
export interface CommandAnswer {
  readonly use: boolean;
  readonly commands: readonly Command[];
}

const plain = (commands: readonly Command[]): readonly Command[] => commands.map(({ role, command }) => ({ role, command }));

const answered = (cfg: Config, answer: CommandAnswer | undefined): boolean =>
  cfg.asks.commands.length === 0 || (answer !== undefined && JSON.stringify(plain(answer.commands)) === JSON.stringify(plain(cfg.asks.commands)));

const question = (cfg: Config): string => [
  "这个项目的 .orch.toml 想换启动 worker 的命令，它会在用户的机器上执行。把下面的整条给用户看，问同不同意：",
  ...cfg.asks.commands.map((a) => `  [${a.role}] 项目的：${a.command}\n    用户自己的：${a.yours}`),
].join("\n");

/** 账本里记着用户的答复。跟着仓库一起来的账本，里面的答复是别人写的。 */
export function mustBeOwnLedger(repo: string, runName: string): void {
  const dir = `.orch/${runName}`;
  if (run(["git", "-C", repo, "ls-files", "--", dir]).out === "") return;
  throw new Exit("LEDGER_COMMITTED", `${dir} 提交进了仓库：账本里记着用户的答复，跟着代码来的不算数。换一个 run 名；确认是自己的，运行 git rm -r --cached ${dir} 再来`);
}

function modeQuestion(cfg: Config, source: ModeSource | undefined): readonly string[] {
  // 命令行带的、账本里记着的，都是用户定过的
  if (source === "flag" || source === "ledger") return [];
  if (cfg.asks.mode) return [`这个项目的 .orch.toml 建议用 ${cfg.asks.mode}。问用户这次照不照它来，再带上 --mode <用户选的>`];
  return source === undefined ? ["缺少 --mode plan|auto|bypass：先在定框时问用户选哪一级（见 references/modes.md）"] : [];
}

export interface Given {
  readonly modeSource: ModeSource | undefined;
  /** --project-command */
  readonly command: string | undefined;
  /** 账本里记着的答复 */
  readonly before: CommandAnswer | undefined;
  /** 技术方案参与多深，还没问过 */
  readonly designOpen: boolean;
}

/** orch init 带来的答复，或者账本里记着的。还有没问的就一次说全，不建账本。 */
export function answersFor(cfg: Config, { modeSource, command: given, before, designOpen }: Given): CommandAnswer | undefined {
  if (given !== undefined && !["yes", "no"].includes(given)) throw new Exit("BAD_ARGS", `--project-command 只能是 yes（用户同意用项目的启动命令）或 no（用自己的），现在是 ${JSON.stringify(given)}`);
  if (given !== undefined && cfg.asks.commands.length === 0) throw new Exit("BAD_ARGS", "项目没有想换启动命令，不用带 --project-command");
  const answer = given !== undefined ? { use: given === "yes", commands: plain(cfg.asks.commands) } : before;
  const open = [
    ...modeQuestion(cfg, modeSource),
    ...(designOpen ? ["缺少 --design deep|light：问用户这次的技术方案想参与多深（见 references/design.md）"] : []),
    ...(answered(cfg, answer) ? [] : [`${question(cfg)}\n  同意就带上 --project-command yes，不同意带 --project-command no`]),
  ];
  if (open.length > 0) throw new Exit("ASK_USER_FIRST", `先问用户，再运行一次：\n${open.join("\n")}`);
  return answer;
}

/** 起 worker 用的配置：项目的启动命令，用户同意过这一条才用。 */
export function launchConfig(repo: string, s: RunState): Config {
  const cfg = loadConfig(repo);
  if (!answered(cfg, s.projectCommand)) throw new Exit("COMMAND_NOT_APPROVED", `没有起 worker。${question(cfg)}\n  问完运行 orch init ${s.run} --project-command yes（或 no），再用 orch spawn 起。orch wait 自动起评审时被拦的，也要你自己起`);
  return s.projectCommand?.use ? withProjectCommands(cfg) : cfg;
}
