import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Args } from "./args";
import { onlyReviewer, orchChild } from "./auto-review";
import { branchFrom, dropBranch, isAncestor, type Advice, type Part } from "./base";
import type { Config } from "./config";
import { HOME, fullShaAt, loadConfig, loadPlan, loadUnits, need, repoRoot, unitsText } from "./context";
import { hasExited } from "./gone";
import { lastReview, lastVerdict } from "./ledger";
import { runLogged, tailOf } from "./limited";
import { acceptanceItems } from "./brief";
import { designPath, partToFollow } from "./design";
import { codeIn, Exit, type Failure } from "./errors";
import { fill } from "./naming";
import { DONE_STATES, FINAL, parseUnits, type Plan, type PlanTask, type Unit } from "./plan";
import { startOf } from "./proc";
import { mustAt, placeFor, runAt, type Place } from "./remote";
import { resultName } from "./results";
import { mustNotDisturb } from "./shared-dir";
import { contentAt, snapshotAt } from "./snapshot";
import { loadState, storeDir, updateState, type FinalState, type RunState, type Worker } from "./state";
import { commandsOf, doneTasks, finalPlaces, fixHint, foreignIn, goalLines, goalsHold, inputsOf, landedWhole, mainApart, notRerun, reviewOf, same, strayTasks, verifyingIn, wholeOf } from "./whole";

// 整体验证：每个任务是在自己的分支上单独验过的，合在一起能不能用，要合起来再验一次。
// 分两步：合好以后跑计划里总的 verify（没写就跑每个任务的）；都过了，起一个评审者逐条核对计划里的整体验收标准。

const GAVE_UP = ["failed", "abandoned"];
const short = (sha: string): string => sha.slice(0, 12);

interface Job {
  readonly place: Place;
  readonly cfg: Config;
  readonly run: string;
  readonly repo: string;
  readonly dir: string;
  readonly plan: Plan;
  readonly units: readonly Unit[];
  readonly ledger: string;
}

/** 任务都有结局、计划和任务清单对得上才验；返回没做成的。 */
function checkEnded(j: Job): readonly Unit[] {
  if (j.plan.tasks.some((t) => t.id === FINAL)) throw new Exit("RESERVED_TASK_ID", `计划里有个任务就叫 ${FINAL}，和整体验证的名字撞了，这个编排只能手工核对`);
  const { unlisted, unplanned } = strayTasks(j.cfg, j.plan, j.units);
  if (unlisted.length > 0) throw new Exit("PLAN_NOT_REGISTERED", `计划里的 ${unlisted.join("、")} 还没有登记，也就还没做：先运行 orch plan ${j.run}`);
  if (unplanned.length > 0) throw new Exit("TASK_NOT_IN_PLAN", `${unplanned.join("、")} 不在计划里，合出来会漏掉它的代码：写进 plan.toml；不要它了就 orch mark ${j.run} <任务> abandoned`);
  const mine = j.units.filter((u) => u.id !== FINAL && j.plan.tasks.some((t) => t.id === u.id));
  const open = mine.filter((u) => !DONE_STATES.includes(u.state) && !GAVE_UP.includes(u.state));
  if (open.length > 0) throw new Exit("TASKS_UNFINISHED", `还有任务没做完，先不做整体验证：${open.map((u) => `${u.id}（${u.state}）`).join("、")}。orch ready ${j.run} 看现在的状态`);
  if (doneTasks(j.plan, j.units).length === 0) throw new Exit("NOTHING_TO_VERIFY", "没有做成的、改过代码的任务，没有东西可以合起来验");
  return mine.filter((u) => GAVE_UP.includes(u.state));
}

const advice = (mainSha: string | undefined, main: Part, notes: readonly string[]): Advice => ({
  lost: (names) => `本机仓库里找不到 ${names.join("、")} 评审通过的提交，先把它们的分支取到本机`,
  conflict: (all, at, why) => [
    `${all.map((x) => x.name).join("、")} 合不到一起，合到 ${at.name} 时${why}`,
    ...(notes.length > 0 ? [...notes.map((n) => `注意：${n}`), "先把本地主线更新到最新再来一次，多半就合得上。还不行，再往下做："] : []),
    fixHint(mainSha),
    ...(all.some((x) => x.sha === main.sha) ? [`前面的分支是用 squash 合并进主线的，也会这样：把还没合的分支 rebase 到主线（git rebase --onto ${short(main.sha!)} <前一个任务评审过的提交> <分支>），重新评审，不用加任务`] : []),
  ].join("\n"),
});

/** 目录里有别人的东西：不拿它算数，也不删。 */
function mustBeOurs(j: Job, final: FinalState): void {
  const foreign = foreignIn(j.place, final);
  if (foreign.length === 0) return;
  // 正在里面评审的人跑测试也会留下东西：等他交了再说，别叫人删
  mustNotDisturb(loadState(j.repo, j.run), FINAL, final.worktree, undefined);
  throw new Exit("FOREIGN_FILES", [
    `${final.worktree} 里有不是 orch 弄的东西，不能拿它算数，也不替你删：`,
    ...foreign.map((l) => `  ${l}`),
    `（上次跑到一半被打断的命令，也会留下这些。）在这里直接改的不会进任何任务分支。要留的先挪走；是修复的话，${fixHint(final.main)}`,
    `都不要了，运行 git worktree remove --force ${final.worktree}，再来一次`,
  ].join("\n"));
}

/** 目录的真实位置：git 报的是真实路径，配置里写的可能经过软链接。 */
const real = (dir: string): string => (existsSync(dir) ? realpathSync(dir) : dir);

/** 分支在别的目录里开着（比如用户检出来看），就没法重新合，也没法放回原处。 */
function mustBeFree(place: Place, branch: string, worktree: string): void {
  const blocks = runAt(place, ["git", "-C", place.repo, "worktree", "list", "--porcelain"]).out.split("\n\n");
  const held = blocks.find((b) => b.split("\n").includes(`branch refs/heads/${branch}`))?.split("\n")[0]?.replace("worktree ", "");
  if (held && real(held) !== real(worktree)) throw new Exit("BRANCH_IN_USE", `分支 ${branch} 在 ${held} 里开着，先在那里换到别的分支（git switch --detach 也行），再来一次`);
}

/** 合好的目录。要合的和上次一样就接着用，不然撤掉重新合。 */
function assemble(j: Job, parts: readonly Part[], notes: readonly string[]): FinalState {
  const { place } = j;
  const inputs = inputsOf(parts, j.plan);
  const mainSha = mainApart(place, parts);
  const { branch, worktree } = finalPlaces(j.cfg, j.repo, j.run);
  const save = (final: FinalState) => updateState(j.repo, j.run, (now) => ({ ...now, final }));
  const old = loadState(j.repo, j.run).final;
  const head = fullShaAt(place, `refs/heads/${branch}`);
  const there = existsSync(worktree);
  runAt(place, ["git", "-C", place.repo, "worktree", "prune"]);
  mustBeFree(place, branch, worktree);
  if (!old?.merging) {
    // 这个分支和目录只有 orch 写。对不上就是别人动过，不替他删
    if (head !== undefined && head !== (old?.sha || undefined)) throw new Exit("FINAL_BRANCH_CHANGED", `分支 ${branch} 不是 orch 上次合出来的样子（现在是 ${short(head)}），不动它。要留的先另起一个分支指过去；不要了就删掉（git worktree remove --force ${worktree}；git branch -D ${branch}），再来一次`);
    if (there && (!old?.sha || old.worktree !== worktree)) throw new Exit("DIR_EXISTS", `${worktree} 已经存在，不是 orch 合出来的，不动它`);
    if (there && old) mustBeOurs(j, old);
    if (old && head !== undefined && same(inputs, old.inputs)) {
      if (there) return old;
      // 目录清理掉了：提交还是那个，核对过的照样算；命令要在新目录里重跑
      mustAt(place, ["git", "-C", place.repo, "worktree", "add", worktree, branch]);
      const again: FinalState = { inputs, sha: old.sha, ...(mainSha ? { main: mainSha } : {}), branch, worktree, passed: [] };
      save(again);
      return again;
    }
  }
  if (there) mustNotDisturb(loadState(j.repo, j.run), FINAL, worktree, undefined);
  if (there || head !== undefined) dropBranch(place, worktree, branch);
  const draft: FinalState = { inputs, sha: "", ...(mainSha ? { main: mainSha } : {}), branch, worktree, passed: [] };
  // 先记下来再动手：合到一半被打断，下次认得出这是自己的半成品
  save({ ...draft, merging: true });
  try {
    branchFrom(place, worktree, branch, parts, (task) => fill(j.cfg.defaults.merge_message, { task, run: j.run }), advice(mainSha, parts[0]!, notes));
  } catch (e) {
    // 里面只有半成品（比如 git 的钩子报了错），撤干净
    dropBranch(place, worktree, branch);
    // 没合成也留一条：别的命令靠它认出 final 是整体验证，不是普通任务
    save(draft);
    throw e;
  }
  const final = { ...draft, sha: mustAt(place, ["git", "-C", worktree, "rev-parse", "HEAD"]) };
  save(final);
  return final;
}

/** 一条命令的输出存在哪。名字跟着命令走，不跟着序号：计划改了，序号会错开。 */
const logOf = (j: Job, cmd: string): string => `${j.dir}/results/${FINAL}-check-${Bun.hash(cmd).toString(36).slice(-6)}.log`;

/** 在合好的目录里跑一条命令，输出全写进日志。跑完马上记，中途被打断的下次接着跑。 */
function check(j: Job, final: FinalState, cmd: string, log: string): Failure | undefined {
  const failed = runLogged(cmd, final.worktree, j.cfg.defaults.verify_minutes, log);
  const left = { ...snapshotAt(j.place, final.worktree), content: contentAt(final.worktree) };
  if (left.head !== final.sha) throw new Exit("VERIFY_COMMITTED", `${cmd} 在 ${final.worktree} 里提交了东西，验的就不是合好的代码了。改掉这条命令再来`);
  updateState(j.repo, j.run, (now) => (now.final ? { ...now, final: { ...now.final, left, passed: failed ? now.final.passed : [...now.final.passed, cmd] } } : now));
  return failed;
}

function runChecks(j: Job, final: FinalState): readonly string[] {
  const tasks = doneTasks(j.plan, j.units);
  const cmds = commandsOf(j.plan, j.units);
  // 有人正在里面评审：再跑命令会和他跑的互相干扰，留下的文件也会让他的结论作废
  if (cmds.some((cmd) => !final.passed.includes(cmd))) mustNotDisturb(loadState(j.repo, j.run), FINAL, final.worktree, undefined);
  cmds.forEach((cmd) => {
    if (final.passed.includes(cmd)) return;
    const log = logOf(j, cmd);
    process.stdout.write(`跑 ${cmd}\n`);
    const failed = check(j, final, cmd, log);
    if (!failed) return;
    if (failed.code === "VERIFY_TIMED_OUT") throw new Exit(failed.code, [
      `${failed.message}：${cmd}。前面过了的不会重跑`,
      `完整输出 ${log}，最后几行：`, ...tailOf(log),
      "先看是卡住了还是本来就这么久：卡住了的查原因；本来就久的，在项目 .orch.toml 的 [defaults] 里把 verify_minutes 调大，再运行一次",
    ].join("\n"));
    const from = tasks.filter((t) => t.verify === cmd).map((t) => t.id);
    const [what, next] = cmd === j.plan.verify
      ? ["计划里总的 verify", `先分清是环境（缺依赖、缺配置文件：写进计划的 setup）、命令写得不对，还是代码的错。是代码的错，${fixHint(final.main)}`]
      : from.length > 0
        ? [`${from.join("、")} 的 verify，单独在自己分支上是过的`, `先分清是环境（缺依赖、缺配置文件：写进计划的 setup），还是几个任务碰在一起出的错。是代码的错，${fixHint(final.main)}`]
        : ["计划里的 setup", "多半是环境或 setup 写得不对，改好再运行一次 orch verify"];
    throw new Exit(cmd === j.plan.verify || from.length > 0 ? failed.code : "SETUP_FAILED", [
      `合在一起以后${failed.message}：${cmd}（${what}）`,
      `目录 ${final.worktree}，完整输出 ${log}，最后几行：`,
      ...tailOf(log),
      next,
    ].join("\n"));
  });
  return cmds;
}

const flat = (cmd: string): string => cmd.replace(/\s+/g, " ");
const ranLine = (j: Job, cmd: string): string => `orch 已经在这个提交上跑过、通过了，不用重跑，输出在 ${logOf(j, cmd)}：${flat(cmd)}`;

/** 没做成的，和它的代码在不在里面：后面的任务可能已经接在它上面了。 */
function lostLines(j: Job, lost: readonly Unit[], sha: string): readonly string[] {
  return lost.map((u) => {
    const at = lastVerdict(j.ledger, u.id)?.head_sha;
    const inside = at !== undefined && at !== "" && isAncestor(j.place, at, sha);
    return `${u.id}（${u.state}${inside ? "，不过它的代码在里面：别的任务接在它上面" : ""}）`;
  });
}

/** 一个做完的任务评的是哪个提交、结果在哪：单个任务验过的，最后的评审者照着引用，不用再走一遍。 */
function doneLine(j: Job, t: PlanTask): string {
  const review = lastReview(j.ledger, t.id);
  const file = review?.file && existsSync(`${j.dir}/${review.file}`) ? `${j.dir}/${review.file}` : undefined;
  return `            做完的：${t.id}「${t.title}」${review ? `，评审过的提交 ${review.sha}` : ""}${file ? `，评审结果 ${file}` : ""}${review?.accepted ? `。协调者确认通过，和评审结果不一致的以这里为准：${flat(review.accepted)}` : ""}`;
}

/** 真的逐条评过的结论。被环境挡住、目录被动过的不能拿来引用。 */
const JUDGED = ["pass", "fix", "accepted"];

/** 现在的标准和上次的逐条对一遍。中间插一条、删一条，编号就错开了，所以只认文字。 */
function matched(now: readonly string[], before: readonly string[]): string {
  const at = now.map((text) => before.indexOf(text));
  const kept = at.flatMap((k, i) => (k < 0 ? [] : [`第 ${i + 1} 条就是上次的第 ${k + 1} 条`]));
  const fresh = at.flatMap((k, i) => (k < 0 ? [`第 ${i + 1} 条`] : []));
  return `            标准和上次的逐条对过了，编号照这里的：${[
    ...(kept.length > 0 ? [kept.join("，")] : []),
    ...(fresh.length > 0 ? [`上次没有、或者改过文字的：${fresh.join("、")}`] : []),
  ].join("；")}`;
}

/** 上次整体评审评到哪、结果在哪。完整的只做一次，之后只核对变了的：不告诉它，每多一个提交就从头再评一遍。 */
function sinceLast(j: Job, sha: string): readonly string[] {
  const last = lastReview(j.ledger, FINAL, (c) => JUDGED.includes(c));
  const file = last?.file ? `${j.dir}/${last.file}` : "";
  if (!last || !existsSync(file) || fullShaAt(j.place, last.sha) === undefined) return [];
  // 结果文件里只有编号，那次每条标准写的什么记在账本里
  const before = loadState(j.repo, j.run).tasks[FINAL]?.workers.find((w) => last.file === `results/${resultName(FINAL, w.role, w.attempt)}`)?.acceptance;
  const byText = before ? "" : "（按文字对，编号可能变了）";
  return [
    `            上次整体评审评的是 ${last.sha}，结果在 ${file}${last.accepted ? `。协调者确认通过，和它不一致的以这里为准：${flat(last.accepted)}` : ""}。这次接着它，只核对变了的：`,
    ...(before ? [matched(acceptanceItems(`ACCEPTANCE\n${goalLines(j.plan).join("\n")}`), before)] : []),
    last.sha === sha
      ? `            代码没变，变的是标准：新加的、改过文字的才核对；文字和上次一样、上次判过 pass 的，evidence 引用上次的结果文件${byText}`
      : `            先看上次的 blocker 和 major 修好没有，再看两次之间的改动：git diff ${last.sha} ${sha}。它碰到的标准（包括标准靠的代码又调用了它的）重新走；没碰到、上次判过 pass 的，evidence 引用上次的结果文件，写明怎么确认没碰到${byText}`,
  ];
}

/** 给评审者的 brief：验收点就是计划里的整体验收标准。 */
function finalBrief(j: Job, final: FinalState, cmds: readonly string[], lost: readonly string[], notes: readonly string[], start: string | undefined, design: string | undefined): string {
  return [
    `GOAL        核对整个编排做出来的东西：${j.plan.goal.replace(/\s+/g, " ")}`,
    "SCOPE       只读，不改任何文件",
    `CONTEXT     提交 ${final.sha} 是当前主线加上所有做完的任务合起来的，就在目录 ${final.worktree}。各任务已经单独评过，不用重评；这次看合在一起以后，下面每条标准成不成立，以及任务之间接得对不对`,
    `            全部改动：git diff ${mustAt(j.place, ["git", "-C", j.place.repo, "rev-parse", "HEAD"])} ${final.sha}（已经合进主线的不在里面）`,
    ...(start ? [`            这轮编排从 ${start} 开始，已经合进主线的也要看：git diff ${start} ${final.sha}。这之后进来的，有问题照常定级；${start.slice(0, 12)} 里就有的才算「原来就有」`] : []),
    ...doneTasks(j.plan, j.units).map((t) => doneLine(j, t)),
    ...(design ? [`            技术方案在 ${design}：合起来以后，方向和它写的不一样的，照实报`] : []),
    ...lost.map((l) => `            没做成的：${l}。靠它才成立的标准照实判 fail`),
    ...notes.map((n) => `            ${n}`),
    "ACCEPTANCE",
    ...goalLines(j.plan),
    "VERIFY      重点是合在一起才会出的问题：要几个任务的代码接起来才成立的标准，真的走一遍用户会走的路径，不只看各任务的测试",
    ...sinceLast(j, final.sha),
    `            单个任务的评审已经走过的标准，先看合起来以后有没有别的改动碰过那块代码、或者它调用的代码：git diff <评审过的提交> ${final.sha} -- <那些文件>。都没碰过就引用那份评审结果，evidence 写它的路径和这条命令的输出，不用重走`,
    ...cmds.map((c) => `            ${ranLine(j, c)}`),
    ...notRerun(j.plan, j.units).map((t) => `            计划里写了总的 verify，${t.id} 自己的这条没有单独重跑，总的没盖住才补跑：${flat(t.verify)}`),
  ].join("\n") + "\n";
}

/** 这个评审者不会再给出结论了。查不到状态的不算：它可能还活着。 */
function neverJudged(w: Worker): boolean {
  if (w.recorded?.failed || w.recorded?.conclusion === "blocked") return true;
  if (w.recorded && w.owes === undefined) return false;
  return w.closed === true || hasExited(w.address);
}

/** 这个提交、这些标准已经起过评审的，说现在到哪了；没起过返回空。 */
function reviewSoFar(j: Job, s: RunState, sha: string): string | undefined {
  const units = parseUnits(unitsText(j.repo, j.run));
  if (goalsHold(s, j.plan, units, j.ledger, sha)) return "整体验收标准也核对过了：整体验证通过";
  const state = units.find((u) => u.id === FINAL)?.state;
  if (state === "failed") throw new Exit("TASK_CLOSED", `整体验证记成了 failed。要接着验，先运行 orch mark ${j.run} ${FINAL} ready`);
  const w = reviewOf(s, j.plan, sha);
  // 没评成的重起一个：没交结果就退出、被关掉的，验证被环境挡住的，自己报了失败的
  if (!w || neverJudged(w)) return undefined;
  if (state === "fixing") throw new Exit("FINAL_NEEDS_FIX_TASK", `上次核对整体验收标准说要修，之后代码和标准都没变。${fixHint(s.final?.main)}`);
  return `整体验收标准的评审已经起过（${w.address}）：没交的 orch wait ${j.run} 等它，交了的 orch result ${j.run} ${FINAL} ${w.role}`;
}

/** 一次只跑一个：两个同时跑，一个会把另一个正在验的目录换掉。 */
function claim(repo: string, run: string): () => void {
  updateState(repo, run, (now) => {
    if (verifyingIn(now)) throw new Exit("VERIFY_RUNNING", `另一个 orch verify 正在跑（进程 ${verifyingIn(now)}），等它跑完再来`);
    return { ...now, verifying: { pid: process.pid, started: startOf(process.pid) } };
  });
  return () => { updateState(repo, run, ({ verifying: _, ...now }) => now); };
}

export function cmdVerify(args: Args): void {
  const run = need(args.pos[0], "run");
  const repo = repoRoot();
  const s = loadState(repo, run);
  if (!s.tracked) throw new Exit("OLD_LEDGER", `编排 ${run} 的账本是升级前建的，orch 不知道该合哪些提交。照旧手工核对`);
  if (!s.planned) throw new Exit("NO_PLAN", `编排 ${run} 还没有计划，orch 不知道该合哪些提交：把任务写进 plan.toml（格式见 references/store.md），运行 orch plan ${run}`);
  const release = claim(repo, run);
  try {
    const cfg = loadConfig(repo);
    const dir = storeDir(repo, run);
    verify(() => ({ place: placeFor(cfg, repo, HOME, undefined), cfg, run, repo, dir, plan: loadPlan(repo, run), units: loadUnits(repo, run), ledger: readFileSync(`${dir}/ledger.tsv`, "utf8") }));
  } finally {
    release();
  }
}

const reminder = (notes: readonly string[]): string => (notes.length > 0 ? "。前面“注意”里的还要自己核对" : "");

function verify(read: () => Job): void {
  const before = read();
  const say = (...lines: string[]) => process.stdout.write(lines.map((l) => `${l}\n`).join(""));
  const gaveUp = checkEnded(before);
  if (landedWhole(before.place, loadState(before.repo, before.run), before.plan, before.units, before.ledger)) return say("整体验证过的代码已经进了主线，做成的任务都在里面：整体验证通过，不用再验");
  const { parts, notes } = wholeOf(before.place, before.plan, before.units, before.ledger);
  const final = assemble(before, parts, notes);
  const lost = lostLines(before, gaveUp, final.sha);
  say(`合好了：分支 ${final.branch}，提交 ${short(final.sha)}，目录 ${final.worktree}`);
  say(...notes.map((n) => `注意：${n}`), ...(lost.length > 0 ? [`没做成的：${lost.join("、")}`] : []));
  const cmds = runChecks(before, final);
  // 命令可能跑了很久：这期间任务、计划、主线变了，刚验的就不是现在的样子
  const j = read();
  checkEnded(j);
  if (!same(inputsOf(wholeOf(j.place, j.plan, j.units, j.ledger).parts, j.plan), final.inputs) || !same(commandsOf(j.plan, j.units), cmds)) throw new Exit("CHANGED_MEANWHILE", "跑验证的时候任务、计划或主线变了，刚验的不算数，再运行一次");
  const left = notRerun(j.plan, j.units).map((t) => t.id);
  say(`${cmds.length} 条命令在合好的代码上都过了${left.length > 0 ? `。跑的是计划里总的 verify，${left.join("、")} 自己的没有单独重跑` : ""}`);

  const count = j.plan.acceptance.length;
  if (count === 0) return say(`计划里没有整体验收标准，不用再核对：整体验证通过${reminder(notes)}`);
  const s = loadState(j.repo, j.run);
  const sofar = reviewSoFar(j, s, final.sha);
  if (sofar) return say(`${sofar}${reminder(notes)}`);
  const brief = `${j.dir}/briefs/${FINAL}-${(s.tasks[FINAL]?.workers.length ?? 0) + 1}.md`;
  // plan 级别用户可能改过 brief：说的还是这个提交、这些标准、跑过的这些命令，就用改过的
  const written = existsSync(brief) ? readFileSync(brief, "utf8") : "";
  const guided = doneTasks(j.plan, j.units).some((t) => partToFollow(s, t.id));
  const fresh = finalBrief(j, final, cmds, lost, notes, s.start, guided ? designPath(j.repo, j.run) : undefined);
  const stands = written.includes(final.sha) && same(acceptanceItems(written), acceptanceItems(fresh)) && cmds.every((c) => written.includes(ranLine(j, c)));
  if (!stands) writeFileSync(brief, fresh);
  const role = onlyReviewer(j.cfg);
  const spawn = ["spawn", j.run, FINAL, typeof role === "string" ? role : "<评审角色>", "--sha", final.sha, "--task-brief", brief, "--brief", brief, "--title", "整体验证"];
  // 在别的终端里跑的（命令太久，放到了 hc 后台），评审者会跟着那个终端一起结束，不在那里起
  if (process.env.HC_TERMINAL_ID !== s.coordinator) return say(`下一步：由协调者在自己的终端里再运行一次 orch verify ${j.run}，命令不会重跑，直接起评审核对 ${count} 条整体验收标准。你就是协调者、只是换了会话的，先运行 orch init ${j.run} 登记成现在这个终端`);
  if (s.mode === "plan" || typeof role === "number") return say(`下一步：核对 ${count} 条整体验收标准，brief 写在 ${brief}${s.mode === "plan" ? "，给用户看过再起（要改验收标准，改 plan.toml 再运行一次，别改 brief）" : ""}：orch ${spawn.join(" ")}`);
  const r = orchChild(j.repo, ...spawn);
  if (r.code !== 0) throw new Exit(codeIn(r.err) ?? "COMMAND_FAILED", `命令都过了，核对整体验收标准的评审没起好：${r.err || r.out}`);
  say(`已经起了评审，逐条核对 ${count} 条整体验收标准。下一步：orch wait ${j.run}`);
}
