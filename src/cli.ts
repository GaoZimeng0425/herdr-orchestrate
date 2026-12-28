import { parseArgs, type Args, type ArgSpec } from "./args";
import { cmdCheck } from "./cmd-check";
import { cmdDesign } from "./cmd-design";
import { cmdFix, cmdTell } from "./cmd-fix";
import { cmdAccept, cmdMark, cmdResult } from "./cmd-result";
import { cmdClean, cmdConfig, cmdInit, cmdMode, cmdPlan, cmdReady, cmdStage } from "./cmd-run";
import { cmdDeliver, cmdSpawn } from "./cmd-spawn";
import { cmdVerify } from "./cmd-verify";
import { cmdWait } from "./cmd-wait";
import { closeFinished } from "./close";
import { repoRoot } from "./context";
import { CODES, describeError, describeFailure, exitOf } from "./errors";
import { workerRefusal } from "./ready";

const USAGE = `orch：编排模式的固定步骤

  orch config                                   合并并校验配置，解析 skill 路径；asks 是项目想要、得先问用户的，hints 是建议
  orch init <run> --mode <plan|auto|bypass> --design <deep|light>
                                                建账本，定位空间，记下级别和用户参与技术方案的程度，给协调者 tab 改名
                                                （配置里有 defaults.mode、或账本里已有级别时可省略 --mode；账本里已有的 --design 也可省略，再带一次就是换）；
                                                项目 .orch.toml 建议了级别、想换启动命令的，没问过用户就停下；
                                                命令的答复用 --project-command <yes|no> 带上，记进账本，项目又改了命令要重新问
  orch mode <run> <plan|auto|bypass>            中途换级别
  orch plan <run>                               校验 .orch/<run>/plan.toml，把新任务追加进 units.tsv；有问题时一次列全
  orch design <run>                             技术方案定好了：校验 .orch/<run>/design.md，记下是哪一版，列出方案变了要告诉谁；
                                                没定、或者定了以后又改过，会改代码的 worker 都起不来
  orch ready <run>                              各状态有几个任务、现在能起哪些、哪些在等谁（依赖没到 verified，或在跑的任务在改同一批文件）
  orch spawn <run> <task> <role> --brief <文件> [--title <短名>] [--base <ref>] [--sha <sha>] [--task-brief <任务 brief>] [--skill <名>]... [--on <机器>] [--model <名>] [--effort <档>] [--allow-overlap] [--retry] [--despite-stop] [--allow-uncommitted]
                                                建 worktree、起 worker、命名、等就绪、发任务；--model / --effort 只换这一个 worker；
                                                result = "review" 的角色必须带 --sha 和 --task-brief：任务 brief 的验收点由 orch 抽出来附给 worker；
                                                按计划拦：依赖没到 verified、或在跑的任务在改同一批文件就不起（后者只拦会改文件的角色，带 --allow-overlap 放行）；
                                                brief 或方案里提到的文件还没提交，在自己分支上干活的就不起（它看不到；带 --allow-uncommitted 放行）；
                                                那台在途的任务到了 max_parallel 就不起新的（已经在途的任务起评审、换人修不受影响）；
                                                失败到了 max_attempts、或任务已经记成 failed / abandoned 就不起；评审轮数到了 max_review_rounds 就拒绝再起；
                                                第一次建分支时接在依赖的、改同一批文件又先做完的任务后面，合不拢就不起；--base 是你自己定起点；
                                                起来以后把任务记成 running（评审是 review）；--retry 表示上次失败了重派，attempts 加一（上一个自己报了失败的，不带也算）
  orch deliver <run> <task> <role> [--brief <文件>]  对话框处理完后补发任务；brief 和 skill 默认用起它时的
  orch wait <run> [--timeout <秒>]              等到有事要处理才返回：谁交了结果、停了没交、卡住、出错、退出，各带下一步的命令；
                                                auto / bypass 级别下，实现者交了合格的结果，它自己起评审再接着等；起不了的写明原因；
                                                实现者停手了、orch check 还在跑的，等它跑完；跑的是旧提交的停掉；
                                                有发给你的消息、到点（默认 580 秒）、没有在干活的也返回
  orch stage <run> <task> <阶段|done|failed>     改 tab 名（done 时收起 tab）
  orch result <run> <task> <role>               读这个角色最新一轮的结果文件并核对格式；远程 worker 写错机器时指出来；
                                                评审结果先逐条核对验收点、提交号和证据，不合格退出 1；
                                                合格的后面跟 orch 判的结论（通过 / 要修 / 有验收点没验 / 待确认 / 结论不算数 / 没评成）；
                                                把结论记进 ledger.tsv，通过的记成 verified，要修的记成 fixing；新内容另存进 results/history/；
                                                只读角色（read_only）改了目录时退出码 4，结论作废；
                                                评审要修、而且在打转或到了轮数上限时退出码 6，照提示换做法
  orch fix <run> <task> [--note <文件>] [--allow-overlap] [--again]
                                                把评审要修的条目写成 briefs/<task>-fix<n>.md，发给原来的实现者；--note 是你要补充的；
                                                名额或文件给了别人就不发；在打转、到了轮数上限、它已经修过 2 轮的退出码 6：清单照写，换人接手；
                                                发过的不重发，确认它没收到才带 --again
  orch tell <run> <task> <role> (--text <一行> | --note <文件>)
                                                给在跑的 worker 发答复或指令，orch wait 会接着等它的结果；要修的走 orch fix
  orch accept <run> <task> --reason <依据>      orch 不敢自己判通过的（补验完的、只做了类型检查的、评审标错了的、调研），由你确认成 verified
  orch mark <run> <task> <landed|failed|abandoned|fixing|ready>
                                                已合并 / 熔断 / 放弃 / 改判成要修 / 用户要重开熔断或放弃了的（attempts 清零），记进 units.tsv
                                                （spawn、result、accept、mark、wait 之后，活干完的 worker 会自动关掉：评审、来帮忙的调研交了并读过，
                                                其余的到任务 verified 或有了别的结局，或者已经换人接手；分支和 worktree 留着，屏幕还能 hc read）
  orch verify <run>                             整体验证：任务都有结局以后，把评审通过的和当前主线合到分支 final 上，跑每个任务的 verify（计划写了总的 verify 就只跑它）；
                                                都过了再起评审，逐条核对计划里的整体验收标准。合不拢、没过的写明怎么办；再运行一次接着上次的做
  orch check <run> <task> [--repo <仓库>]        实现者在最后的提交上跑计划里这个任务的 verify，由 orch 记下提交号、过没过和输出；
                                                过了的同一个提交不再跑，评审者也看得到；没过满 2 次也不再跑整条，改了代码重新算；中途断了再运行一次，接着等原来那遍，不另跑一份。唯一一条能在 worker 里运行的命令，起它时会把整条命令给它
  orch clean <run> [--dry-run]                  关掉剩下的 worker、删干净的 worktree

报错的样子：orch <命令>: [CODE] 具体是哪个、下一步做什么。CODE 说是哪一种错，全表和每一种的意思在 src/errors.ts。
退出码：0 成功；1 错误；2 worker 卡在对话框（按提示处理）；3 未就绪或送达未确认；4 只读角色改了目录，或目录核对不了；
        5 在 worker 里运行（worker 不向下派工，只能用 orch check）；6 修复在打转，或评审到了轮数上限；64 参数错误`;

const COMMANDS: Record<string, { readonly run: (args: Args) => void; readonly spec: ArgSpec }> = {
  config: { run: cmdConfig, spec: { pos: 0 } },
  init: { run: cmdInit, spec: { pos: 1, opts: ["mode", "design", "project-command"] } },
  mode: { run: cmdMode, spec: { pos: 2 } },
  plan: { run: cmdPlan, spec: { pos: 1 } },
  design: { run: cmdDesign, spec: { pos: 1 } },
  ready: { run: cmdReady, spec: { pos: 1 } },
  spawn: { run: cmdSpawn, spec: { pos: 3, opts: ["brief", "title", "base", "sha", "task-brief", "skill", "on", "model", "effort"], bools: ["allow-overlap", "retry", "despite-stop", "allow-uncommitted"] } },
  deliver: { run: cmdDeliver, spec: { pos: 3, opts: ["brief", "skill", "on"] } },
  stage: { run: cmdStage, spec: { pos: 3 } },
  result: { run: cmdResult, spec: { pos: 3 } },
  fix: { run: cmdFix, spec: { pos: 2, opts: ["note"], bools: ["allow-overlap", "again"] } },
  tell: { run: cmdTell, spec: { pos: 3, opts: ["text", "note"] } },
  wait: { run: cmdWait, spec: { pos: 1, opts: ["timeout"] } },
  accept: { run: cmdAccept, spec: { pos: 2, opts: ["reason"] } },
  mark: { run: cmdMark, spec: { pos: 3 } },
  verify: { run: cmdVerify, spec: { pos: 1 } },
  check: { run: cmdCheck, spec: { pos: 2, opts: ["repo"] } },
  clean: { run: cmdClean, spec: { pos: 1, bools: ["dry-run"] } },
};

/** worker 能运行的：不派工，只跑它自己任务的 verify。 */
const FOR_WORKERS = ["check"];

export function main(argv: readonly string[], env: Record<string, string | undefined> = process.env): number {
  const refused = FOR_WORKERS.includes(argv[0] ?? "") ? undefined : workerRefusal(env);
  if (refused) {
    process.stderr.write(`orch: ${describeFailure({ code: "IN_WORKER", message: refused })}\n`);
    return CODES.IN_WORKER;
  }
  const [cmd, ...rest] = argv;
  const command = cmd ? COMMANDS[cmd] : undefined;
  if (!command) {
    process.stdout.write(USAGE + "\n");
    if (!cmd || cmd === "help" || cmd === "--help") return 0;
    process.stderr.write(`orch: ${describeFailure({ code: "BAD_ARGS", message: `没有 ${cmd} 这个命令，有哪些见上面` })}\n`);
    return CODES.BAD_ARGS;
  }
  const code = attempt(cmd!, () => command.run(parseArgs(rest, command.spec)));
  if (code !== 64 && CLOSES.includes(cmd!)) sweep(cmd!, rest, code === 0);
  return code;
}

/** 这些命令之后可能有 worker 的活干完了。命令本身报了错也要看：评审要修又在打转时退出码是 6，评审者一样干完了。 */
const CLOSES = ["spawn", "result", "accept", "mark", "wait", "verify"];

/** 关不成不影响命令的结果，下一条命令会再试。spawn 的输出是给程序读的 JSON，不往里加话。 */
function sweep(cmd: string, rest: readonly string[], ok: boolean): void {
  try {
    const closed = closeFinished(repoRoot(), parseArgs(rest, COMMANDS[cmd]!.spec).pos[0]!);
    if (closed.length > 0 && cmd !== "spawn") process.stdout.write(`活干完了，已经关掉：${closed.join("、")}\n`);
  } catch (e) {
    // 命令自己已经报了错（比如没有这个编排），不再跟着报一遍
    if (ok) process.stderr.write(`orch ${cmd}: 关掉干完活的 worker 没成，下次再试：${describeError(e)}\n`);
  }
}

function attempt(cmd: string, body: () => void): number {
  try {
    body();
    return 0;
  } catch (e) {
    process.stderr.write(`orch ${cmd}: ${describeError(e)}\n`);
    return exitOf(e);
  }
}
