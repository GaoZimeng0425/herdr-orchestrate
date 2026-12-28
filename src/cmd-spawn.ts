import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Args } from "./args";
import { launchConfig } from "./asks";
import { autoReviewed } from "./auto-review";
import { branchFrom, dropBranch, missingFrom, partsFor, reviewBase, type Part } from "./base";
import { acceptanceItems } from "./brief";
import { checkCommand, ranLines } from "./checks";
import { parseEffort, resolveRole, type Role } from "./config";
import { designHold, designPath, partToFollow } from "./design";
import { HOME, SKILL_DIR, fullShaAt, isFile, isReview, loadConfig, loadPlan, loadUnits, need, repoRoot, skillsAt, stopLine, unitsText } from "./context";
import { describeError, Exit } from "./errors";
import { admit } from "./gate";
import { hasExited } from "./gone";
import { unitRow } from "./ledger";
import { adoptIds, coordinatorAddress as replyAddress, splitId } from "./machine";
import { buildMessage, type MessageParts } from "./message";
import { fill, paneTitle, tabTitle, terminalName } from "./naming";
import { launchArgv, readiness, type TerminalInfo } from "./ready";
import { recordSpawn } from "./record";
import { FINAL } from "./plan";
import { mustAt, placeFor, runAt, type Place } from "./remote";
import { foreignResultPaths, resultName } from "./results";
import { sendText, whereIs } from "./send";
import { mustNotDisturb, sharedDir } from "./shared-dir";
import { snapshotAt } from "./snapshot";
import { currentWorkers, loadState, storeDir, updateState, withWorker, type RunState, type Worker } from "./state";
import { json, run } from "./sys";
import { unseenBy } from "./unseen";
import { finalDirTask, fixStreak } from "./whole";
import { rename, tabAlive } from "./window";

// 起 worker：过闸门、建 worktree、起终端、等就绪、发任务。

interface Made {
  /** 新建的分支从哪个提交开始；沿用已有的目录或分支就没有 */
  readonly base?: string;
  /** 明写的 --base 里没有的前面的任务 */
  readonly missing?: readonly Part[];
}

function makeWorktree(place: Place, mode: Worker["mode"], dir: string, branch: string, base: string | undefined, sha: string | undefined, parts: () => ReturnType<typeof partsFor>, message: (name: string) => string): Made {
  if (mode === "none" || mode === "task") return {};
  const repo = place.repo;
  if (runAt(place, ["test", "-e", dir]).code === 0) {
    if (runAt(place, ["git", "-C", dir, "rev-parse", "--git-dir"]).code !== 0) throw new Exit("DIR_EXISTS", `目录已存在但不是 git worktree：${dir}`);
    // 评审的目录按提交检出：里面是别的提交，就是别的编排或上次留下的，照它评就评错了代码
    if (mode === "detached" && runAt(place, ["git", "-C", dir, "rev-parse", "HEAD"]).out !== fullShaAt(place, need(sha, "--sha（评审要检出的 commit）"))) throw new Exit("DIR_AT_OTHER_COMMIT", `${dir} 已经存在，检出的不是要评的提交。确认没人在用，运行 git worktree remove ${dir} 再来起`);
    return {};
  }
  if (mode === "detached") {
    mustAt(place, ["git", "-C", repo, "worktree", "add", "--detach", dir, need(sha, "--sha（评审要检出的 commit）")]);
    return {};
  }
  const branchExists = runAt(place, ["git", "-C", repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).code === 0;
  if (branchExists) {
    mustAt(place, ["git", "-C", repo, "worktree", "add", dir, branch]);
    return {};
  }
  const before = parts();
  if (base) mustAt(place, ["git", "-C", repo, "worktree", "add", dir, "-b", branch, base]);
  else branchFrom(place, dir, branch, before, message);
  const start = mustAt(place, ["git", "-C", dir, "rev-parse", "HEAD"]);
  const missing = base ? missingFrom(place, before, start) : [];
  return { base: start, ...(missing.length > 0 ? { missing } : {}) };
}

const READY_TIMEOUT_MS = 90_000;

function waitReady(s: RunState, task: string, w: Worker, briefPath: string): void {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    const info = json<TerminalInfo & { exit_code?: number | null }>(["hc", "get", "--json", w.address]);
    const r = readiness(info);
    if (r === "ready") return;
    const screen = () => run(["hc", "read", "--lines", "0", w.address]).out;
    if (r === "blocked") {
      throw new Exit("WORKER_BLOCKED", `${w.address} 卡在对话框上，任务还没发。\n看清是什么对话框、处理后运行：orch deliver ${s.run} ${task} ${w.role}${s.tracked ? "" : ` --brief ${briefPath}`}\n--- 屏幕 ---\n${screen()}`);
    }
    if (r === "error") throw new Exit("WORKER_ERROR", `${w.address} 启动出错，任务还没发。\n--- 屏幕 ---\n${screen()}`);
    if (r === "exited") throw new Exit("WORKER_EXITED", `${w.address} 已退出（exit ${info.exit_code ?? "?"}），任务没发。检查该角色的 command 配置。\n--- 最后输出 ---\n${run(["hc", "read", "--lines", "20", w.address]).out}`);
    if (Date.now() > deadline) throw new Exit("WORKER_NOT_READY", `${w.address} ${READY_TIMEOUT_MS / 1000} 秒内没有报告就绪，任务还没发；hc read ${w.address} 看看`);
    run(["hc", "wait", w.address, "--timeout", "5", "--json"]);
  }
}

/** 实现者最后那遍 verify 怎么跑；评审者、在别的机器上的没有。 */
function lastCheck(s: RunState, task: string, w: Worker, minutes: number): MessageParts["check"] {
  const verify = s.planned && !w.sha ? loadPlan(s.repo, s.run).tasks.find((t) => t.id === task)?.verify ?? "" : "";
  const command = checkCommand(s, task, w, verify);
  return command ? { command, verify, minutes, own: w.mode === "none" } : undefined;
}

/** 定好的技术方案里它要照做的那一节。来帮忙的调研不给。 */
function designFor(s: RunState, task: string, role: Role, via: string | undefined): MessageParts["design"] {
  const review = isReview(role);
  const part = role.read_only && !review ? undefined : partToFollow(s, task);
  return part ? { part, file: whereIs(designPath(s.repo, s.run), via), review } : undefined;
}

function deliver(p: ReturnType<typeof prepare>, w: Worker): void {
  const { state: s, task, briefPath, skills, rules, place } = p;
  const minutes = p.cfg.defaults.verify_minutes;
  waitReady(s, task, w, briefPath);
  const via = place.via;
  // 另一台的仓库里可能还没有这个提交：给了也查不了，就不给
  const start = w.sha && s.start ? fullShaAt(place, s.start) : undefined;
  const message = buildMessage({
    task,
    reportVia: via,
    rules,
    skills,
    brief: readFileSync(briefPath, "utf8"),
    design: designFor(s, task, p.role, via),
    acceptance: w.acceptance,
    range: w.sha && w.base ? { base: w.base, sha: w.sha, apart: w.apart, start } : undefined,
    check: lastCheck(s, task, w, minutes),
    // 输出在协调者这台，别的机器上读不到：那边照旧自己跑。重新读账本：起它之前可能刚记上一条（见 runningCheck）
    ran: w.sha && !w.machine ? ranLines(loadState(s.repo, s.run), task, w.sha, minutes) : undefined,
    decisions: w.acceptance ? (s.tasks[task]?.decisions ?? []).map((d) => ("file" in d ? whereIs(d.file, via) : d.text)) : undefined,
    quiet: w.quiet,
    reportPath: `${storeDir(s.repo, s.run)}/results/${resultName(task, w.role, w.attempt)}`,
    coordinator: replyAddress(s.coordinator, via),
    standing: readFileSync(`${storeDir(s.repo, s.run)}/standing.md`, "utf8"),
  });
  const sent = sendText(w.address, message);
  if (sent.state === "refused") throw new Exit("NOT_SENT", `任务没有发出去：${sent.detail}`);
  if (sent.state === "unsure") {
    if (s.tracked) updateState(s.repo, s.run, (now) => withWorker(now, task, { ...(now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w), unsure: true }));
    throw new Exit("SEND_UNCONFIRMED", `hc send 没有确认送达：${sent.detail}；先 hc read ${w.address}，不要盲目重发`);
  }
  updateState(s.repo, s.run, (now) => {
    const { unsure: _, ...latest } = now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w;
    return withWorker(now, task, { ...latest, delivered: true, ...(now.tracked ? { owes: Date.now() } : {}) });
  });
}

/**
 * 按评审校验的角色（roles.toml 里 result = "review"）起 worker 必备的两样：要评的提交记进账本，
 * 任务 brief 的验收点抽出来附给它。缺了哪样 orch result 就没东西可对，所以在这里拦住。
 */
function reviewTarget(place: Place, opt: Args["opt"]): { readonly sha: string; readonly acceptance: readonly string[] } {
  const given = need(opt.sha?.[0], "--sha <提交>（评审绑定被评的提交）");
  const sha = fullShaAt(place, given);
  if (sha === undefined) throw new Exit("COMMIT_NOT_FOUND", `--sha ${given} 在${place.machine ? ` ${place.machine} 的` : "这个"}仓库里找不到这个提交`);
  const taskBriefPath = resolve(need(opt["task-brief"]?.[0], "--task-brief <任务 brief>（评审要对照它的验收点，就是起实现者用的那份 brief）"));
  if (!isFile(taskBriefPath)) throw new Exit("FILE_NOT_FOUND", `任务 brief 文件不存在：${taskBriefPath}`);
  const acceptance = acceptanceItems(readFileSync(taskBriefPath, "utf8"));
  if (acceptance.length === 0) {
    throw new Exit("NO_ACCEPTANCE", `任务 brief 的 ACCEPTANCE 栏切不出验收点：${taskBriefPath}\n评审要逐条对照验收点，这一栏至少写一条可检查的验收，一行一条（见 references/brief.md）`);
  }
  return { sha, acceptance };
}

/** 被评提交的 tree。在仓库里查，不依赖 worktree；提交号是 prepare 里查实过的全长，认不错。 */
function reviewedTree(place: Place, sha: string): string {
  return mustAt(place, ["git", "-C", place.repo, "rev-parse", `${sha}^{tree}`]);
}

function prepare(args: Args, phase: "spawn" | "deliver") {
  const { pos, opt, bool } = args;
  const [runName, task, roleName] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "role")];
  const repo = repoRoot();
  const state = loadState(repo, runName);
  const cfg = phase === "spawn" ? launchConfig(repo, state) : loadConfig(repo);
  // --model / --effort 只换这一个 worker（比如修复打转后给接手的升一档），不改配置文件
  const role = resolveRole(cfg, roleName, { model: opt.model?.[0], effort: opt.effort?.[0] === undefined ? undefined : parseEffort(opt.effort[0]) });
  const prevTask = state.tasks[task];
  // 补发跟着要补的那个 worker；新起的默认跟着实现者的机器：分支在那台，评审和修复都要用它。
  // 旧账本的 terminal 是手工填的，不靠它，照旧跟着上一个 worker
  const owner = state.tracked ? unitRow(unitsText(repo, runName), task)?.terminal : undefined;
  const resend = phase === "deliver" ? prevTask?.workers.findLast((w) => w.role === roleName) : undefined;
  const follow = phase === "deliver" ? resend : prevTask?.workers.find((w) => w.address === owner);
  const machine = opt.on?.[0] ?? (follow ?? prevTask?.workers.at(-1))?.machine;
  const place = placeFor(cfg, repo, HOME, machine);
  const skills = skillsAt(place, [...role.skills, ...(opt.skill ?? resend?.skills ?? [])]);
  if (skills.missing.length > 0) throw new Exit("SKILL_NOT_FOUND", `skill 找不到：${skills.missing.join(", ")}（查找顺序：${place.repo}/.claude/skills → ${place.home}/.claude/skills${machine ? `，在 ${machine} 上` : ""}）`);
  const rulesPath = `${SKILL_DIR}/roles/${role.rules}.md`;
  if (!isFile(rulesPath)) throw new Exit("FILE_NOT_FOUND", `守则文件不存在：${rulesPath}`);
  const briefPath = resolve(need(opt.brief?.[0] ?? resend?.brief, "--brief <文件>"));
  if (!isFile(briefPath)) throw new Exit("FILE_NOT_FOUND", `brief 文件不存在：${briefPath}`);
  // 已经有的结果文件可以引用（评审要看实现者交了什么）；还不存在的，就是在叫 worker 往那里写
  const foreign = foreignResultPaths(readFileSync(briefPath, "utf8")).filter((p) => !existsSync(`${storeDir(repo, runName)}/${p}`));
  if (foreign.length > 0) throw new Exit("RESULT_PATH_IN_BRIEF", `brief 里自己写了结果文件路径：${foreign.join(", ")}。结果路径由 orch 写进 REPORT 段（按轮次分开），从 brief 里删掉它`);
  // 按评审校验的角色：提交号和验收点记进账本、附给 worker；放在最后，它要去 worker 那台的仓库里查提交。
  // 补发的是同一个 worker，用账本里记着的，不再要参数：卡在对话框时给的补发命令只带 --brief
  const review = role.result === "review" && phase === "spawn" ? reviewTarget(place, opt) : undefined;
  return { runName, task, roleName, repo, cfg, role, state, prevTask, place, skills: skills.paths, rules: readFileSync(rulesPath, "utf8"), briefPath, opt, bool, review };
}

/** 方案没定，会改代码的不发任务，评它的也不发：照没定的写、照没定的评，都要重来。架构师、调研、整体验证不等。 */
function mustBeDesigned(p: ReturnType<typeof prepare>): void {
  const { state: s, task, role } = p;
  if (!s.design || !s.planned) return;
  const inPlan = loadPlan(p.repo, p.runName);
  if (role.read_only && !(isReview(role) && inPlan.writers.has(task))) return;
  const known = inPlan.tasks.some((t) => t.id === task);
  const hold = known ? designHold(s, task)
    : `任务 ${task} 不在计划里：先写进 plan.toml，运行 orch plan ${p.runName}，再给它在 design.md 的「各任务」里加一节，运行 orch design ${p.runName}`;
  if (hold) throw new Exit(known ? "DESIGN_NOT_SETTLED" : "TASK_NOT_IN_PLAN", `任务没有发给 ${p.roleName}。${hold}`);
}

/** 在自己的分支上干活的，brief 和方案里提到的文件都要提交过，它才看得到。 */
function mustBeCommitted(p: ReturnType<typeof prepare>): void {
  if (p.role.worktree !== "branch" || p.bool.has("allow-uncommitted")) return;
  const unseen = unseenBy(p.repo, [readFileSync(p.briefPath, "utf8"), partToFollow(p.state, p.task) ?? ""]);
  if (unseen.length === 0) return;
  throw new Exit("UNCOMMITTED", [
    `没有起 worker。brief 或技术方案里提到的这些还没提交，它在自己的目录里看不到，或者看到的是旧的：`,
    ...unseen.map((path) => `  ${path}`),
    "先提交再起，只提交这几个；里面有用户没说过的改动，先问用户。用不着它看到的，带 --allow-uncommitted",
  ].join("\n"));
}

export function cmdSpawn(args: Args): void {
  const p = prepare(args, "spawn");
  const { state: state0, prevTask, place } = p;
  const stop = stopLine(p.repo, p.runName);
  if (stop && !p.bool.has("despite-stop")) throw new Exit("STOPPED", `standing.md 顶上写着「${stop}」，不起新的 worker。原因修好了就删掉那一行；这个 worker 就是派去修这个原因的，带 --despite-stop`);
  mustBeDesigned(p);
  mustBeCommitted(p);
  // 评审轮数到上限就不再起：继续修下去只是烧钱，改成由协调者逐条裁定（见 references/failure.md 的修复循环）
  const sameRole = prevTask?.workers.filter((w) => w.role === p.roleName).length ?? 0;
  const whole = p.task === FINAL && state0.final !== undefined;
  const rounds = whole ? fixStreak(state0) : currentWorkers(prevTask).filter((w) => w.role === p.roleName).length;
  if (whole && rounds >= p.cfg.defaults.max_review_rounds) throw new Exit("REVIEW_LIMIT", `整体验证连着 ${rounds} 次都说要修，到了 max_review_rounds，不再起评审。把剩下的条目告诉用户；用户说接着来，运行 orch mark ${p.runName} ${FINAL} failed，再 orch mark ${p.runName} ${FINAL} ready，重新数`);
  if (isReview(p.role) && rounds >= p.cfg.defaults.max_review_rounds) {
    throw new Exit("REVIEW_LIMIT", `任务 ${p.task} 已经评审了 ${rounds} 轮，到了 max_review_rounds，不再起评审。剩下的要修的条目由你逐条裁定：值得修的另立任务，其余搁置或驳回，每条记进 decisions.tsv，并告诉用户。裁定完，分支没有新提交的 orch accept，有的 orch mark 成 abandoned、由新任务接着改；一轮合格的结论都没有的，orch mark 成 failed`);
  }
  const title = p.opt.title?.[0] ?? prevTask?.title ?? need(undefined, "--title <任务短名>（第一次起这个任务时必填）");
  const attempt = sameRole + 1;
  const vars = { repo: basename(p.repo), task: p.task, run: p.runName, role: p.roleName };
  const baseDir = resolve(place.repo, fill(p.cfg.defaults.worktree_dir, whole ? { ...vars, task: finalDirTask(p.cfg, p.runName) } : vars));
  const shared = p.role.worktree === "task" && p.review ? sharedDir(place, state0, state0.tracked ? unitsText(p.repo, p.runName) : "", p.task, p.review.sha) : undefined;
  const mode = p.role.worktree === "task" && !shared ? "detached" : p.role.worktree;
  const dir = shared ?? (mode === "none" ? place.repo
    : mode === "detached" ? `${baseDir}-${p.roleName}${attempt > 1 ? `-${attempt}` : ""}`
    : baseDir);
  if (mode !== "detached" || whole) mustNotDisturb(state0, p.task, whole ? state0.final!.worktree : dir, place.machine);
  // 按评审校验的角色记下被评提交的 tree，orch result 用它认出「修了又绕回原样」。提交本身 prepare 里已经查实了；
  // 放在建 worktree 之前：取不到就直接报错，不留下一个空 worktree
  const tree = p.review ? reviewedTree(place, p.review.sha) : undefined;
  const last = currentWorkers(prevTask).findLast((w) => w.role === p.roleName);
  const left = last !== undefined && last.owes !== undefined && !last.closed && !last.cut && hasExited(last.address);
  // 评审者没评成（退出了、被环境挡住），不是这个任务做失败了，评审轮数会管住它。整体验证不数轮数，在这里数，不然会一直重起
  const died = whole ? left || last?.recorded?.conclusion === "blocked" : left && !isReview(p.role);
  const { retry, fresh } = admit(p.repo, p.runName, p.cfg, {
    task: p.task, role: p.roleName, machine: place.machine, review: isReview(p.role), readOnly: p.role.read_only,
    retry: p.bool.has("retry"), died, allowOverlap: p.bool.has("allow-overlap"), seen: sameRole,
  });
  // 旧账本的状态和结论是手工记的，不照它接
  const branch = fill(p.cfg.defaults.branch, vars);
  const made = makeWorktree(place, mode, dir, branch, p.opt.base?.[0], p.opt.sha?.[0], () => (state0.tracked && state0.planned
    ? partsFor(place, loadPlan(p.repo, p.runName), loadUnits(p.repo, p.runName), readFileSync(`${storeDir(p.repo, p.runName)}/ledger.tsv`, "utf8"), p.task)
    : []), (task) => fill(p.cfg.defaults.merge_message, { task, run: p.runName }));
  try {
    launch(p, { title, attempt, dir, mode, branch, tree, retry, fresh, made });
  } catch (e) {
    // 没起成、没记进账本的，刚建的分支也撤掉：留着的话，下次起就沿用它，前面的任务后来改了也接不上
    const recorded = loadState(p.repo, p.runName).tasks[p.task]?.workers.some((w) => w.role === p.roleName && w.attempt === attempt);
    if (made.base && !recorded) dropBranch(place, dir, branch);
    throw e;
  }
}

interface Launch {
  readonly title: string;
  readonly attempt: number;
  readonly dir: string;
  readonly mode: Worker["mode"];
  readonly branch: string;
  readonly tree: string | undefined;
  readonly retry: boolean;
  readonly fresh: boolean;
  readonly made: Made;
}

/** 目录备好了：起终端、记账、发任务。 */
function launch(p: ReturnType<typeof prepare>, l: Launch): void {
  const { state: state0, prevTask, place } = p;
  const { title, attempt, dir, tree, retry, fresh, made } = l;
  // 换人接手、评审都沿用建分支时记的
  const origin = prevTask?.workers.findLast((w) => w.base !== undefined && !w.sha);
  const base = made.base ?? (origin?.base && p.review ? reviewBase(place, origin.base, p.review.sha) : origin?.base);
  const apart = made.base ? made.missing?.filter((x): x is Required<Part> => x.sha !== undefined) : origin?.apart;
  // 只读角色的目录快照要在 worker 起来之前拍，它才是「起跑时的样子」
  const snapshot = p.role.read_only ? snapshotAt(place, dir) : undefined;

  // tab 属于某台机器的空间，换了机器就不能沿用
  const reusable = prevTask?.tab && splitId(prevTask.tab).machine === place.machine && tabAlive(prevTask.tab);
  const liveTab = reusable ? prevTask.tab : undefined;
  const space = place.space ?? state0.space;
  const labels = ["--label", `herdr.space=${space}`, ...(liveTab ? ["--label", `herdr.tab=${splitId(liveTab).id}`] : [])];
  const on = place.machine ? ["--on", place.machine] : [];
  const name = terminalName({ repo: p.repo, run: p.runName, task: p.task, role: attempt > 1 ? `${p.roleName}${attempt}` : p.roleName });
  const launched = json<{ address: string }>(["hc", "run", "--bg", "--json", ...on, "--name", name, "--cwd", dir, ...labels,
    "--label", `orch.run=${p.runName}`, "--label", `orch.task=${p.task}`, "--label", `orch.role=${p.roleName}`, "--", ...launchArgv(place.shell ?? (process.env.SHELL || "/bin/zsh"), p.role.command)]);
  const adopt = adoptIds(launched.address);
  const tab = liveTab ?? adopt.tab;
  const worker: Worker = { role: p.roleName, attempt, address: launched.address, worktree: dir, mode: l.mode, delivered: false, machine: place.machine, ...(snapshot ? { snapshot } : {}), ...(tree ? { tree } : {}), ...(base ? { base } : {}), ...(apart?.length ? { apart } : {}), ...(autoReviewed(state0, p.role) ? { quiet: true } : {}), ...(p.review ?? {}), brief: p.briefPath, ...(p.opt.skill ? { skills: p.opt.skill } : {}) };
  try {
    recordSpawn(p.repo, p.runName, worker, {
      task: p.task, title, role: p.roleName, review: isReview(p.role), readOnly: p.role.read_only, brief: p.briefPath, retry, fresh,
      branch: p.role.worktree === "branch" ? l.branch : "",
    }, tab);
  } catch (e) {
    // 没记下来的 worker 谁也看不见，重跑还会再起一个：关掉它。它还没收到任务，没有东西可丢
    run(["hc", "kill", launched.address]);
    run(["hc", "rm", launched.address]);
    throw new Exit("NOT_RECORDED", `worker 起来了但没能记进账本，已经关掉 ${launched.address}，可以重跑：${describeError(e)}`);
  }
  rename("tab", tab, tabTitle(p.task, title, paneTitle(p.roleName, attempt)));
  rename("pane", adopt.pane, paneTitle(p.roleName, attempt));
  deliver(p, worker);
  process.stdout.write(JSON.stringify({ address: launched.address, name, machine: place.machine ?? null, worktree: dir, tab, delivered: true, ...(made.missing ? { missingUpstream: made.missing.map((x) => x.name) } : {}) }) + "\n");
}

export function cmdDeliver(args: Args): void {
  const p = prepare(args, "deliver");
  const s = p.state;
  const w = [...(s.tasks[p.task]?.workers ?? [])].reverse().find((x) => x.role === p.roleName);
  if (!w) throw new Exit("NO_WORKER", `任务 ${p.task} 没有 ${p.roleName} worker`);
  if (w.delivered) throw new Exit("ALREADY_SENT", `${w.address} 的任务已经送达过，不重发；要追加内容用 ${s.tracked ? "orch tell" : "hc send"}`);
  if (w.machine !== p.place.machine) throw new Exit("OTHER_MACHINE", `${w.address} 在 ${w.machine ?? "本机"}，与 --on 不一致`);
  mustBeDesigned(p);
  deliver(p, w);
  process.stdout.write(JSON.stringify({ address: w.address, delivered: true }) + "\n");
}
