import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { homedir } from "node:os";
import { parseArgs, UsageError, type Args, type ArgSpec } from "./args";
import { parseConfig, parseEffort, resolveRole, resolveSkills, type Config, type Role } from "./config";
import { fill, terminalName, tabTitle, paneTitle, coordinatorTitle } from "./naming";
import { landingFor, parseRunMode, pickRunMode, type RunMode } from "./mode";
import { foreignResultPaths, pickResult, resultName } from "./results";
import { fixFingerprint, judgeReview, resultProblem, type Judgement, type Review } from "./verdict";
import { detectLoop, type Round } from "./loop";
import { BUSY_STATES, DONE_STATES, UNITS_HEADER, overlapsIn, parsePlan, parseUnits, readinessOf, unitsLine, type Plan, type Unit } from "./plan";
import { acceptanceItems } from "./brief";
import { reviewProblems } from "./review";
import { buildMessage } from "./message";
import { run, must, json } from "./sys";
import { readiness, launchArgv, workerRefusal, type TerminalInfo } from "./ready";
import { adoptIds, coordinatorAddress as replyAddress, splitId } from "./machine";
import { checkMachine, existingFiles, mustAt, placeFor, runAt, type Place } from "./remote";
import { diffSnapshots, snapshotAt } from "./snapshot";
import { LEDGER_HEADER, unitRow, type Conclusion, type UnitRow } from "./ledger";
import { MARKS, acceptTask, acceptable, changesCode, markTask, recordResult, recordSpawn, type Mark, type Recorded } from "./record";
import { loadState, saveState, storeDir, updateState, withWorker, type RunState, type Snapshot, type Worker } from "./state";
import { replaceFile, withLock } from "./lock";

const SKILL_DIR = resolve(import.meta.dir, "..");
const HOME = homedir();

class Exit extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

function repoRoot(): string {
  return must(["git", "rev-parse", "--show-toplevel"]);
}

function loadConfig(repo: string): Config {
  const project = `${repo}/.orch.toml`;
  return parseConfig(readFileSync(`${SKILL_DIR}/roles.toml`, "utf8"), existsSync(project) ? readFileSync(project, "utf8") : null);
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new Exit(64, `缺少参数：${what}`);
  return value;
}

function coordinatorAddress(): string {
  return need(process.env.HC_TERMINAL_ID, "环境变量 HC_TERMINAL_ID（协调者必须跑在 hc 终端里）");
}

interface LsTab { id: string; name: string; terminals: { terminal: string; pane: string }[] }
interface LsSpace { id: string; tabs: LsTab[] }

function findHome(terminal: string): { space: string; tab: string } {
  const ls = json<{ spaces: LsSpace[] }>(["herdr-app", "ls"]);
  for (const sp of ls.spaces) {
    const tab = sp.tabs.find((t) => t.terminals.some((x) => x.terminal === terminal));
    if (tab) return { space: sp.id, tab: tab.id };
  }
  throw new Exit(1, `在 herdr-app ls 里找不到终端 ${terminal} 所在的空间`);
}

function tabAlive(tab: string): boolean {
  const ls = json<{ spaces: LsSpace[] }>(["herdr-app", "ls"]);
  return ls.spaces.some((sp) => sp.tabs.some((t) => t.id === tab));
}

function rename(kind: "tab" | "pane", id: string, name: string): boolean {
  const cmd = kind === "tab"
    ? ["herdr-app", "do", "tab.rename", "--id", id, "--name", name]
    : ["herdr-app", "do", "pane.rename", "--pane", id, "--name", name];
  return run(cmd).code === 0;
}

function ensureFile(path: string, content: string): void {
  if (!existsSync(path)) writeFileSync(path, content);
}

function cmdConfig(): void {
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const roles = Object.fromEntries(Object.keys(cfg.roles).map((name) => {
    const r = resolveRole(cfg, name);
    return [name, { ...r, required: resolveSkills(r.skills, repo, HOME, existsSync), optional: resolveSkills(r.optional_skills, repo, HOME, existsSync) }];
  }));
  const coordinator = resolveSkills(cfg.coordinator.skills, repo, HOME, existsSync);
  const machines = checkMachines(cfg);
  process.stdout.write(JSON.stringify({ defaults: cfg.defaults, roles, coordinator, machines }, null, 2) + "\n");
  const missing = [...Object.values(roles).flatMap((r) => r.required.missing), ...coordinator.missing];
  if (missing.length > 0) throw new Exit(1, `必需的 skill 找不到：${[...new Set(missing)].join(", ")}`);
  const broken = Object.values(machines).flatMap((m) => m.problems);
  if (broken.length > 0) throw new Exit(1, `机器配置有问题：\n${broken.join("\n")}`);
}

function checkMachines(cfg: Config) {
  const names = Object.keys(cfg.machines);
  if (names.length === 0) return {};
  const spaces = json<{ spaces: LsSpace[] }>(["herdr-app", "ls"]).spaces.map((sp) => sp.id);
  return Object.fromEntries(names.map((name) => {
    const problems = checkMachine(cfg, name, spaces);
    if (problems.length > 0) return [name, { ...cfg.machines[name], problems }];
    const place = placeFor(cfg, "", "", name);
    const roles = Object.fromEntries(Object.keys(cfg.roles).map((r) => [r, skillsAt(place, resolveRole(cfg, r).skills)]));
    const missing = Object.values(roles).flatMap((s) => s.missing.map((n) => `${name}：那台找不到 skill ${n}`));
    return [name, { ...cfg.machines[name], repo: place.repo, roles, problems: [...new Set(missing)] }];
  }));
}

function skillsAt(place: Place, names: readonly string[]) {
  const candidates = names.flatMap((n) => [`${place.repo}/.claude/skills/${n}/SKILL.md`, `${place.home}/.claude/skills/${n}/SKILL.md`]);
  return resolveSkills(names, place.repo, place.home, existingFiles(place, candidates));
}

function runModeArg<T>(pick: () => T): T {
  try {
    return pick();
  } catch (e) {
    throw new Exit(64, e instanceof Error ? e.message : String(e));
  }
}

function cmdInit(args: Args): void {
  const { pos, opt } = args;
  const runName = need(pos[0], "run 名");
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const dir = storeDir(repo, runName);
  const prev = existsSync(`${dir}/run.json`) ? loadState(repo, runName) : null;
  const picked = runModeArg(() => pickRunMode(opt.mode?.[0], prev?.mode, cfg.defaults.mode));
  if (!picked) throw new Exit(64, "缺少 --mode plan|auto|bypass：先在定框时问用户选哪一级（见 references/modes.md）");
  const { mode, source: modeSource } = picked;
  mkdirSync(`${dir}/briefs`, { recursive: true });
  mkdirSync(`${dir}/results`, { recursive: true });
  const exclude = `${must(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"])}/info/exclude`;
  const excludeText = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!excludeText.split("\n").includes(".orch/")) appendFileSync(exclude, (excludeText.endsWith("\n") || !excludeText ? "" : "\n") + ".orch/\n");
  ensureFile(`${dir}/standing.md`, "1. worker 只提交到自己的分支，不 push、不合并、不删 worktree；落地由协调者负责。\n2. 只改 brief 的 SCOPE 允许的路径。\n");
  ensureFile(`${dir}/units.tsv`, `${UNITS_HEADER}\n`);
  ensureFile(`${dir}/ledger.tsv`, `${LEDGER_HEADER}\n`);
  ensureFile(`${dir}/gates.md`, "# 待拍板\n");
  ensureFile(`${dir}/followups.md`, "# 留到收尾修的 minor\n");
  const coordinator = coordinatorAddress();
  const home = findHome(coordinator);
  // 已有的账本保持原样：没有 planned 这个键的是加计划之前建的，不要求有计划；没有 tracked 的仍由协调者手工记。
  // 拿着锁重新读：别的命令可能刚改过它
  const saved = withLock(dir, () => {
    const now = existsSync(`${dir}/run.json`) ? loadState(repo, runName) : undefined;
    const next: RunState = { run: runName, repo, space: home.space, coordinator, mode: modeSource === "flag" ? mode : now?.mode ?? mode, planned: now ? now.planned : false, tracked: now ? now.tracked : true, tasks: now?.tasks ?? {} };
    saveState(next);
    return next;
  });
  const { planned } = saved;
  const renamed = rename("tab", home.tab, coordinatorTitle(runName, mode));
  process.stdout.write(JSON.stringify({ store: dir, space: home.space, coordinator, mode, modeSource, planned, landing: landingFor(mode, cfg.defaults.landing), tabRenamed: renamed }) + "\n");
}

/** 用户中途换级别：从下一个决定起按新级别，账本和协调者 tab 名同步改。 */
function cmdMode(args: Args): void {
  const { pos } = args;
  const [runName, value] = [need(pos[0], "run"), need(pos[1], "级别（plan / auto / bypass）")];
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const mode = runModeArg(() => parseRunMode(value));
  updateState(repo, runName, (now) => ({ ...now, mode }));
  const renamed = rename("tab", findHome(s.coordinator).tab, coordinatorTitle(runName, mode));
  process.stdout.write(JSON.stringify({ run: runName, from: s.mode ?? null, mode, landing: landingFor(mode, loadConfig(repo).defaults.landing), tabRenamed: renamed }) + "\n");
}

const planProblems = (path: string, problems: readonly string[], next: string): string => [`计划 ${path} 有 ${problems.length} 处问题，${next}：`, ...problems.map((p) => `  - ${p}`)].join("\n");

/** 读并校验 .orch/<run>/plan.toml。每次用都重新校验：协调者可能 orch plan 之后又改了它。 */
function loadPlan(repo: string, runName: string): Plan {
  const path = `${storeDir(repo, runName)}/plan.toml`;
  if (!existsSync(path)) throw new Exit(1, `没有找到计划 ${path}：把任务写进这个文件（格式见 references/store.md），运行 orch plan ${runName}`);
  const parsed = parsePlan(readFileSync(path, "utf8"), loadConfig(repo).roles);
  if ("problems" in parsed) throw new Exit(1, planProblems(path, parsed.problems, `改完运行 orch plan ${runName}`));
  return parsed.plan;
}

const loadUnits = (repo: string, runName: string): Unit[] => {
  const path = `${storeDir(repo, runName)}/units.tsv`;
  return existsSync(path) ? parseUnits(readFileSync(path, "utf8")) : [];
};

/** 读计划、校验，把计划里新出现的任务追加进 units.tsv。已有的行不动。 */
function cmdPlan(args: Args): void {
  const runName = need(args.pos[0], "run 名");
  const repo = repoRoot();
  loadState(repo, runName);
  const dir = storeDir(repo, runName);
  const path = `${dir}/plan.toml`;
  if (!existsSync(path)) throw new Exit(1, `没有找到计划 ${path}：把任务写进这个文件（格式见 references/store.md），再运行 orch plan ${runName}`);
  const parsed = parsePlan(readFileSync(path, "utf8"), loadConfig(repo).roles);
  if ("problems" in parsed) throw new Exit(1, planProblems(path, parsed.problems, "改完再运行一次"));
  const plan = parsed.plan;
  const unitsPath = `${dir}/units.tsv`;
  const added = withLock(dir, () => {
    const before = existsSync(unitsPath) ? readFileSync(unitsPath, "utf8") : "";
    const have = new Set(parseUnits(before).map((u) => u.id));
    const fresh = plan.tasks.filter((t) => !have.has(t.id));
    if (fresh.length > 0) replaceFile(unitsPath, (before === "" ? `${UNITS_HEADER}\n` : before.endsWith("\n") ? before : `${before}\n`) + `${fresh.map(unitsLine).join("\n")}\n`);
    return fresh;
  });
  updateState(repo, runName, (now) => ({ ...now, planned: true }));
  const overlaps = overlapsIn(plan);
  process.stdout.write([
    `计划通过：${plan.tasks.length} 个任务，${plan.acceptance.length} 条整体验收标准都有任务认领。${added.length > 0 ? `往 units.tsv 追加了 ${added.map((t) => t.id).join("、")}。` : "units.tsv 里都有了。"}`,
    ...(overlaps.length > 0 ? [
      "这些任务没有依赖关系、又改同一批文件，会一前一后跑。orch ready 会排好，不用改计划；确认要让它们同时改，在后起的那个上带 --allow-overlap：",
      ...overlaps.map((o) => `  ${o.a} 和 ${o.b}：${o.paths.join("、")}`),
    ] : []),
    "下一步：补全 standing.md，然后 orch ready 看现在能起哪些。",
  ].join("\n") + "\n");
}

/** 现在能起哪些、哪些在等谁。只读 units.tsv 的 state 和计划，不改任何东西。 */
function cmdReady(args: Args): void {
  const runName = need(args.pos[0], "run 名");
  const repo = repoRoot();
  const plan = loadPlan(repo, runName);
  const units = loadUnits(repo, runName);
  const busy = units.filter((u) => BUSY_STATES.includes(u.state)).length;
  const limit = loadConfig(repo).defaults.max_parallel;
  const full = busy >= limit;
  const can: string[] = [];
  const waits: string[] = [];
  const outside: string[] = [];
  for (const u of units) {
    if (DONE_STATES.includes(u.state) || ["failed", "abandoned"].includes(u.state) || BUSY_STATES.includes(u.state)) continue;
    const r = readinessOf(plan, units, u.id, false);
    if (r === undefined) outside.push(u.id);
    else if (r.state === "ready") can.push(`  ${u.id}`);
    else waits.push(`  ${u.id}  ${r.why}`);
  }
  const counts = [...Map.groupBy(units, (u) => u.state)].map(([state, us]) => `${state} ${us.length}`);
  process.stdout.write([
    `共 ${units.length} 个任务：${counts.join("、")}。`,
    `在跑 ${busy} 个，上限 ${limit}${full ? "，已经满了，等有任务到 verified 再起" : ""}。`,
    ...(can.length > 0 ? [`现在可以起${full ? "（等腾出名额）" : ""}：`, ...can] : ["现在没有可以起的。"]),
    ...(waits.length > 0 ? ["等着：", ...waits] : []),
    ...(outside.length > 0 ? [`不在计划里，不查依赖和文件：${outside.join("、")}`] : []),
  ].join("\n") + "\n");
}

/**
 * 起 worker 之前按计划拦两道：新账本必须先有计划；计划里的任务，依赖没到 verified、或者有在跑的任务在改同一批文件，就不起。
 * 文件这一道只拦会改文件的角色：评审、调研不改文件，不用等。
 */
function guardPlan(runName: string, repo: string, task: string, planned: boolean | undefined, allowOverlap: boolean, readOnly: boolean): void {
  if (planned === false) throw new Exit(1, `编排 ${runName} 还没有计划：把任务写进 ${storeDir(repo, runName)}/plan.toml（格式见 references/store.md），运行 orch plan ${runName}，再来起 worker`);
  if (!planned) return;
  const plan = loadPlan(repo, runName);
  const units = loadUnits(repo, runName);
  const r = readinessOf(plan, units, task, allowOverlap || readOnly);
  if (r?.state === "waits") {
    // --allow-overlap 只放行得了文件互斥，放行不了依赖：这句提示只在等文件时给
    const files = readinessOf(plan, units, task, true)?.state === "ready";
    throw new Exit(1, `任务 ${task} 现在不能起，${r.why}。orch ready ${runName} 看现在能起哪些${files ? "；确认要同时改，带 --allow-overlap" : ""}`);
  }
}

function makeWorktree(place: Place, mode: Worker["mode"], dir: string, branch: string, base: string | undefined, sha: string | undefined): void {
  if (mode === "none") return;
  const repo = place.repo;
  if (runAt(place, ["test", "-e", dir]).code === 0) {
    if (runAt(place, ["git", "-C", dir, "rev-parse", "--git-dir"]).code !== 0) throw new Exit(1, `目录已存在但不是 git worktree：${dir}`);
    return;
  }
  if (mode === "detached") {
    mustAt(place, ["git", "-C", repo, "worktree", "add", "--detach", dir, need(sha, "--sha（评审要检出的 commit）")]);
    return;
  }
  const branchExists = runAt(place, ["git", "-C", repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).code === 0;
  mustAt(place, branchExists
    ? ["git", "-C", repo, "worktree", "add", dir, branch]
    : ["git", "-C", repo, "worktree", "add", dir, "-b", branch, ...(base ? [base] : [])]);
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
      throw new Exit(2, `${w.address} 卡在对话框上，任务还没发。\n看清是什么对话框、处理后运行：orch deliver ${s.run} ${task} ${w.role} --brief ${briefPath}\n--- 屏幕 ---\n${screen()}`);
    }
    if (r === "error") throw new Exit(3, `${w.address} 启动出错，任务还没发。\n--- 屏幕 ---\n${screen()}`);
    if (r === "exited") throw new Exit(3, `${w.address} 已退出（exit ${info.exit_code ?? "?"}），任务没发。检查该角色的 command 配置。\n--- 最后输出 ---\n${run(["hc", "read", "--lines", "20", w.address]).out}`);
    if (Date.now() > deadline) throw new Exit(3, `${w.address} ${READY_TIMEOUT_MS / 1000} 秒内没有报告就绪，任务还没发；hc read ${w.address} 看看`);
    run(["hc", "wait", w.address, "--timeout", "5", "--json"]);
  }
}

function deliver(s: RunState, task: string, w: Worker, briefPath: string, skills: readonly string[], rules: string, via: string | undefined): void {
  waitReady(s, task, w, briefPath);
  const message = buildMessage({
    task,
    reportVia: via,
    rules,
    skills,
    brief: readFileSync(briefPath, "utf8"),
    acceptance: w.acceptance,
    reportPath: `${storeDir(s.repo, s.run)}/results/${resultName(task, w.role, w.attempt)}`,
    coordinator: replyAddress(s.coordinator, via),
    standing: readFileSync(`${storeDir(s.repo, s.run)}/standing.md`, "utf8"),
  });
  const sent = json<{ started?: boolean }>(["hc", "send", "--json", w.address, message]);
  if (!sent.started) throw new Exit(3, `hc send 没有确认送达：${JSON.stringify(sent)}；先 hc read ${w.address}，不要盲目重发`);
  updateState(s.repo, s.run, (now) => {
    const latest = now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w;
    return withWorker(now, task, { ...latest, delivered: true });
  });
}

/** 把提交号在这里写成全长；不是这台仓库里的提交返回 undefined。end-of-options：提交号出自模型，不能被当成选项。 */
function fullShaAt(place: Place, sha: string): string | undefined {
  const r = runAt(place, ["git", "-C", place.repo, "rev-parse", "--verify", "--quiet", "--end-of-options", `${sha}^{commit}`]);
  return r.code === 0 ? r.out : undefined;
}

/**
 * 按评审校验的角色（roles.toml 里 result = "review"）起 worker 必备的两样：要评的提交记进账本，
 * 任务 brief 的验收点抽出来附给它。缺了哪样 orch result 就没东西可对，所以在这里拦住。
 */
function reviewTarget(place: Place, opt: Args["opt"]): { readonly sha: string; readonly acceptance: readonly string[] } {
  const given = need(opt.sha?.[0], "--sha <提交>（评审绑定被评的提交）");
  const sha = fullShaAt(place, given);
  if (sha === undefined) throw new Exit(1, `--sha ${given} 在${place.machine ? ` ${place.machine} 的` : "这个"}仓库里找不到这个提交`);
  const taskBriefPath = resolve(need(opt["task-brief"]?.[0], "--task-brief <任务 brief>（评审要对照它的验收点，就是起实现者用的那份 brief）"));
  if (!existsSync(taskBriefPath)) throw new Exit(1, `任务 brief 文件不存在：${taskBriefPath}`);
  const acceptance = acceptanceItems(readFileSync(taskBriefPath, "utf8"));
  if (acceptance.length === 0) {
    throw new Exit(1, `任务 brief 的 ACCEPTANCE 栏切不出验收点：${taskBriefPath}\n评审要逐条对照验收点，这一栏至少写一条可检查的验收，一行一条（见 references/brief.md）`);
  }
  return { sha, acceptance };
}

function prepare(args: Args, phase: "spawn" | "deliver") {
  const { pos, opt, bool } = args;
  const [runName, task, roleName] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "role")];
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  // --model / --effort 只换这一个 worker（比如修复打转后给接手的升一档），不改配置文件
  const role = resolveRole(cfg, roleName, { model: opt.model?.[0], effort: opt.effort?.[0] === undefined ? undefined : parseEffort(opt.effort[0]) });
  const state = loadState(repo, runName);
  const prevTask = state.tasks[task];
  // 同一任务的评审、修复默认跟着上一个 worker 的机器：评审要看得到实现者的分支
  const machine = opt.on?.[0] ?? prevTask?.workers.at(-1)?.machine;
  const place = placeFor(cfg, repo, HOME, machine);
  const skills = skillsAt(place, [...role.skills, ...(opt.skill ?? [])]);
  if (skills.missing.length > 0) throw new Exit(1, `skill 找不到：${skills.missing.join(", ")}（查找顺序：${place.repo}/.claude/skills → ${place.home}/.claude/skills${machine ? `，在 ${machine} 上` : ""}）`);
  const rulesPath = `${SKILL_DIR}/roles/${role.rules}.md`;
  if (!existsSync(rulesPath)) throw new Exit(1, `守则文件不存在：${rulesPath}`);
  const briefPath = resolve(need(opt.brief?.[0], "--brief <文件>"));
  if (!existsSync(briefPath)) throw new Exit(1, `brief 文件不存在：${briefPath}`);
  // 已经有的结果文件可以引用（评审要看实现者交了什么）；还不存在的，就是在叫 worker 往那里写
  const foreign = foreignResultPaths(readFileSync(briefPath, "utf8")).filter((p) => !existsSync(`${storeDir(repo, runName)}/${p}`));
  if (foreign.length > 0) throw new Exit(1, `brief 里自己写了结果文件路径：${foreign.join(", ")}。结果路径由 orch 写进 REPORT 段（按轮次分开），从 brief 里删掉它`);
  // 按评审校验的角色：提交号和验收点记进账本、附给 worker；放在最后，它要去 worker 那台的仓库里查提交。
  // 补发的是同一个 worker，用账本里记着的，不再要参数：卡在对话框时给的补发命令只带 --brief
  const review = role.result === "review" && phase === "spawn" ? reviewTarget(place, opt) : undefined;
  return { runName, task, roleName, repo, cfg, role, state, prevTask, place, skills: skills.paths, rules: readFileSync(rulesPath, "utf8"), briefPath, opt, bool, review };
}

function cmdSpawn(args: Args): void {
  const p = prepare(args, "spawn");
  const { state: state0, prevTask, place } = p;
  guardPlan(p.runName, p.repo, p.task, p.state.planned, p.bool.has("allow-overlap"), p.role.read_only);
  // 评审轮数到上限就不再起：继续修下去只是烧钱，改成由协调者逐条裁定（见 references/failure.md 的修复循环）
  const reviewedTimes = prevTask?.workers.filter((w) => w.role === p.roleName).length ?? 0;
  if (isReview(p.role) && reviewedTimes >= p.cfg.defaults.max_review_rounds) {
    throw new Exit(1, `任务 ${p.task} 已经评审了 ${reviewedTimes} 轮，到了 max_review_rounds，不再起评审。剩下的要修的条目由你逐条裁定：值得修的另立任务，其余搁置或驳回，每条记进 decisions.tsv，并告诉用户。裁定完，分支没有新提交的 orch accept，有的 orch mark 成 abandoned、由新任务接着改；一轮合格的结论都没有的，orch mark 成 failed`);
  }
  const title = p.opt.title?.[0] ?? prevTask?.title ?? need(undefined, "--title <任务短名>（第一次起这个任务时必填）");
  const attempt = (prevTask?.workers.filter((w) => w.role === p.roleName).length ?? 0) + 1;
  const vars = { repo: basename(p.repo), task: p.task, run: p.runName, role: p.roleName };
  const baseDir = resolve(place.repo, fill(p.cfg.defaults.worktree_dir, vars));
  const dir = p.role.worktree === "none" ? place.repo
    : p.role.worktree === "detached" ? `${baseDir}-${p.roleName}${attempt > 1 ? `-${attempt}` : ""}`
    : baseDir;
  // 按评审校验的角色记下被评提交的 tree，orch result 用它认出「修了又绕回原样」。提交本身 prepare 里已经查实了；
  // 放在建 worktree 之前：取不到就直接报错，不留下一个空 worktree
  const tree = p.review ? reviewedTree(place, p.review.sha) : undefined;
  makeWorktree(place, p.role.worktree, dir, fill(p.cfg.defaults.branch, vars), p.opt.base?.[0], p.opt.sha?.[0]);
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
  const worker: Worker = { role: p.roleName, attempt, address: launched.address, worktree: dir, mode: p.role.worktree, delivered: false, machine: place.machine, ...(snapshot ? { snapshot } : {}), ...(tree ? { tree } : {}), ...(p.review ?? {}) };
  try {
    recordSpawn(p.repo, p.runName, worker, {
      task: p.task, title, role: p.roleName, review: isReview(p.role), readOnly: p.role.read_only, brief: p.briefPath, retry: p.bool.has("retry"),
      branch: p.role.worktree === "branch" ? fill(p.cfg.defaults.branch, vars) : "",
    }, tab);
  } catch (e) {
    // 没记下来的 worker 谁也看不见，重跑还会再起一个：关掉它。它还没收到任务，没有东西可丢
    run(["hc", "kill", launched.address]);
    run(["hc", "rm", launched.address]);
    throw new Exit(1, `worker 起来了但没能记进账本，已经关掉 ${launched.address}，可以重跑：${e instanceof Error ? e.message : String(e)}`);
  }
  rename("tab", tab, tabTitle(p.task, title, paneTitle(p.roleName, attempt)));
  rename("pane", adopt.pane, paneTitle(p.roleName, attempt));
  deliver(state0, p.task, worker, p.briefPath, p.skills, p.rules, place.via);
  process.stdout.write(JSON.stringify({ address: launched.address, name, machine: place.machine ?? null, worktree: dir, tab, delivered: true }) + "\n");
}

function cmdDeliver(args: Args): void {
  const p = prepare(args, "deliver");
  const s = p.state;
  const w = [...(s.tasks[p.task]?.workers ?? [])].reverse().find((x) => x.role === p.roleName);
  if (!w) throw new Exit(1, `任务 ${p.task} 没有 ${p.roleName} worker`);
  if (w.delivered) throw new Exit(1, `${w.address} 的任务已经送达过，不重发；要追加内容用 hc send`);
  if (w.machine !== p.place.machine) throw new Exit(1, `${w.address} 在 ${w.machine ?? "本机"}，与 --on 不一致`);
  deliver(s, p.task, w, p.briefPath, p.skills, p.rules, p.place.via);
  process.stdout.write(JSON.stringify({ address: w.address, delivered: true }) + "\n");
}

/** tab 名跟着阶段走，done 时顺便收起。窗口只是给人看的，改不成不影响记账。 */
function showStage(s: RunState, task: string, stage: string): boolean {
  const t = s.tasks[task];
  if (!t?.tab) return false;
  const ok = rename("tab", t.tab, tabTitle(task, t.title, stage));
  if (stage === "done") run(["herdr-app", "do", "tab.settle", "--id", t.tab]);
  return ok;
}

/** 分支最新的提交是不是评审的那个。到实现者那台去查：评审可能起在另一台，那台的分支是旧的。 */
function branchAt(cfg: Config, s: RunState, task: string, row: UnitRow, sha: string): "same" | "moved" | "unknown" {
  const owner = s.tasks[task]?.workers.find((w) => w.address === row.terminal);
  const head = row.branch ? fullShaAt(placeFor(cfg, s.repo, HOME, owner?.machine), `refs/heads/${row.branch}`) : undefined;
  if (head === undefined) return "unknown";
  return head === sha ? "same" : "moved";
}

/** 评审类的角色：结果按评审判定，任务跟着它的结论走。只写了守则、没写 result 的自定义角色也算。 */
const isReview = (role: Pick<Role, "rules" | "result">): boolean => role.result === "review" || role.rules === "reviewer";

const readOnlyIn = (cfg: Config) => (role: string): boolean => cfg.roles[role]?.read_only ?? false;

/** orch 不敢自己判通过的（没验全、只做了类型检查、评审标错了、调研没有评审），由协调者确认，理由记进账本。 */
function cmdAccept(args: Args): void {
  const [runName, task] = [need(args.pos[0], "run"), need(args.pos[1], "task")];
  const reason = need(args.opt.reason?.[0]?.trim(), "--reason <为什么可以算通过，或补验的证据>");
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const s = loadState(repo, runName);
  const seen = acceptable(repo, runName, task, readOnlyIn(cfg));
  if (seen.last && branchAt(cfg, s, task, seen.row, seen.last.head_sha) === "moved") {
    throw new Exit(1, `评审的是 ${seen.last.head_sha.slice(0, 12)}，${seen.row.branch} 上已经有新提交，那个结论作废。对最新的提交重新起评审；评审轮数已经用完的，把剩下的另立任务，这个 orch mark 成 abandoned`);
  }
  acceptTask(repo, runName, task, reason, readOnlyIn(cfg), seen);
  showStage(s, task, "done");
  process.stdout.write(`${task} 记成 verified，理由写进了 ledger.tsv\n`);
}

function cmdMark(args: Args): void {
  const [runName, task, mark] = [need(args.pos[0], "run"), need(args.pos[1], "task"), need(args.pos[2], MARKS.join(" / "))];
  if (!MARKS.includes(mark as Mark)) throw new Exit(64, `只能记成 ${MARKS.join(" / ")}，现在是 ${mark}。verified 由 orch result 或 orch accept 记`);
  const repo = repoRoot();
  markTask(repo, runName, task, mark as Mark);
  const stage: Partial<Record<Mark, string>> = { failed: "failed", abandoned: "已放弃", fixing: "修复" };
  const shown = stage[mark as Mark];
  if (shown) showStage(loadState(repo, runName), task, shown);
  process.stdout.write(`${task} 记成 ${mark}\n`);
}

function cmdStage(args: Args): void {
  const { pos } = args;
  const [runName, task, stage] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "阶段（文字，或 done / failed）")];
  const s = loadState(repoRoot(), runName);
  const t = s.tasks[task];
  if (!t?.tab) throw new Exit(1, `任务 ${task} 还没有 tab`);
  const ok = showStage(s, task, stage);
  process.stdout.write(JSON.stringify({ tab: t.tab, name: tabTitle(task, t.title, stage), renamed: ok }) + "\n");
}

function cmdClean(args: Args): void {
  const { pos, bool } = args;
  const runName = need(pos[0], "run");
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const dry = bool.has("dry-run");
  const workers = Object.values(s.tasks).flatMap((t) => t.workers);
  if (!dry) workers.forEach((w) => { run(["hc", "kill", w.address]); run(["hc", "rm", w.address]); });
  const cfg = loadConfig(repo);
  const machines = [...new Set(workers.map((w) => w.machine))];
  const perMachine = machines.map((machine) => {
    const place = placeFor(cfg, repo, HOME, machine);
    const dirs = [...new Set(workers.filter((w) => w.machine === machine && w.mode !== "none").map((w) => w.worktree))]
      .filter((d) => runAt(place, ["test", "-e", d]).code === 0);
    const dirty = dirs.map((d) => ({ machine: machine ?? null, dir: d, changes: runAt(place, ["git", "-C", d, "status", "--porcelain"]).out })).filter((x) => x.changes);
    const removable = dirs.filter((d) => !dirty.some((x) => x.dir === d));
    if (!dry) { removable.forEach((d) => mustAt(place, ["git", "-C", place.repo, "worktree", "remove", d])); runAt(place, ["git", "-C", place.repo, "worktree", "prune"]); }
    return { removed: removable.map((d) => (machine ? `${machine}:${d}` : d)), dirty };
  });
  const dirty = perMachine.flatMap((x) => x.dirty);
  process.stdout.write(JSON.stringify({ dryRun: dry, terminals: workers.map((w) => w.address), removed: perMachine.flatMap((x) => x.removed), kept: dirty }, null, 2) + "\n");
  if (dirty.length > 0) throw new Exit(1, "有未提交改动的 worktree 没删，见 kept；先问用户怎么处理");
}

/** 远程 worker 忘了用 hc file write 时，结果会落在它自己那台；在这里拦下，不让协调者误判为没交。 */
function cmdResult(args: Args): void {
  const { pos } = args;
  const [runName, task, roleName] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "role")];
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const dir = `${storeDir(repo, runName)}/results`;
  const w = [...(s.tasks[task]?.workers ?? [])].reverse().find((x) => x.role === roleName);
  const found = pickResult(task, roleName, w?.attempt, existsSync(dir) ? readdirSync(dir) : []);
  if (found) {
    const text = readFileSync(`${dir}/${found}`, "utf8");
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new Exit(1, `结果文件不是合法 JSON：${dir}/${found}`); }
    // 先看格式：task 对得上、outcome 是规定的取值；评审类的角色（守则是 reviewer.md）结果里带 verdict 和 findings，也先看格式。
    // 格式不对的只让它改格式、不改动结论，所以这一层放在最前面
    const cfg = loadConfig(repo);
    const role = resolveRole(cfg, roleName);
    const problem = resultProblem(parsed, task);
    const review = !problem && isReview(role) ? judgeReview(parsed as Record<string, unknown>) : undefined;
    const bad = problem ?? (typeof review === "string" ? review : undefined);
    if (bad) {
      throw new Exit(1, [`结果文件格式不对：${dir}/${found}`, bad, `让这个 worker 按守则里的结果文件格式重写，结论不变只改格式：hc send ${w?.address ?? "<它的地址>"} "${task} 指令: 结果文件格式不对，见 ${dir}/${found}"`].join("\n"));
    }
    // 再看内容：按评审校验的角色（result = "review"）对照它起跑时附上的验收点逐条核对，不合格的不能拿来判结论，打回重评。
    // 升级前起的评审 worker 没附验收点（账本里没有这一项），它的结果内容不查，和升级前一样
    if (w?.acceptance && role.result === "review") {
      const place = placeFor(cfg, repo, HOME, w.machine);
      const problems = reviewProblems(parsed, { acceptance: w.acceptance, sha: w.sha, fullSha: (sha) => fullShaAt(place, sha) });
      if (problems.length > 0) {
        throw new Exit(1, [
          `评审结果不合格，不能拿它裁定（${found}）：`,
          ...problems.map((x) => `- ${x}`),
          `打回重评：orch spawn ${runName} ${task} ${roleName} --sha ${w.sha?.slice(0, 12) ?? "<提交>"} --task-brief <任务 brief> --brief <新的评审 brief>`,
        ].join("\n"));
      }
    }
    process.stdout.write(text.endsWith("\n") ? text : text + "\n");
    const read = { runName, task, roleName, w, found, text, parsed: parsed as Record<string, unknown>, review: typeof review === "string" ? undefined : review };
    const touched = readonlyProblem(task, roleName, w);
    if (touched) {
      // 结论先不用，但要留一条：确认目录是别人动的以后，协调者靠它 orch accept
      const r = settle(repo, cfg, s, read, touched.conclusion);
      throw new Exit(4, r?.conclusion ? `${touched.message}\n确认是别人改的、评审也没有要修的，运行 orch accept ${runName} ${task} --reason "<谁改的>" 才算通过` : touched.message);
    }
    const recorded = settle(repo, cfg, s, read, undefined);
    if (review && typeof review !== "string") {
      printReview(review, runName, task, found, w?.acceptance ?? [], s.tracked ?? false, recorded?.conclusion);
      printRecorded(recorded, runName, task);
      // 要修的结论出来后，看它是不是在打转、是不是到了轮数上限；是就退出 6，让协调者换做法
      if (review.judgement === "fix") fixLoopCheck(s, task, roleName, review, dir);
    } else {
      printRecorded(recorded, runName, task);
      const row = recorded ? unitRow(readFileSync(`${storeDir(repo, runName)}/units.tsv`, "utf8"), task) : undefined;
      const research = row !== undefined && !changesCode(s, row.role ?? "", task, readOnlyIn(cfg));
      if (research && (parsed as Record<string, unknown>).outcome === "succeeded") process.stdout.write(`没有评审这一步：抽查出处以后运行 orch accept ${runName} ${task} --reason "<抽查了什么>"\n`);
    }
    return;
  }
  const path = `${dir}/${w ? resultName(task, roleName, w.attempt) : `${task}-${roleName}-<轮次>.json`}`;
  const strayAt = w?.machine && runAt(placeFor(loadConfig(repo), repo, HOME, w.machine), ["test", "-f", path]).code === 0;
  const hint = strayAt
    ? `它写到了 ${w.machine} 本地的同名路径。让它补写：hc send ${w.address} "${task} 指令: 结果文件要用 hc file write --on <协调者机器> 写回协调者机器，见 REPORT"`
    : "worker 还没写；hc read 看它的屏幕";
  throw new Exit(1, `结果文件不在本机：${path}\n${hint}`);
}

interface ReadResult {
  readonly runName: string;
  readonly task: string;
  readonly roleName: string;
  readonly w: Worker | undefined;
  readonly found: string;
  readonly text: string;
  readonly parsed: Record<string, unknown>;
  readonly review: Review | undefined;
}

/** 把读到的结果记进账本。旧账本（没有 tracked）不记，返回空。override 是判定之外的结论，盖过评审自己的。 */
function settle(repo: string, cfg: Config, s: RunState, r: ReadResult, override: Conclusion | undefined): (Recorded & { readonly conclusion?: Conclusion }) | undefined {
  if (!s.tracked || !r.w) return undefined;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const sha = r.w.sha ?? str(r.parsed.head_sha);
  const judged = r.review && r.review.judgement !== "failed" && r.parsed.outcome === "succeeded" ? r.review.judgement : undefined;
  const conclusion = judged === undefined ? undefined : override ?? conclusionFor(repo, cfg, s, r, judged, sha);
  const recorded = recordResult(repo, r.runName, r.w, {
    task: r.task, role: r.roleName, file: r.found, text: r.text,
    ...(conclusion ? { verdict: { conclusion, depth: str(r.parsed.verdict), sha } } : {}),
    ...(readOnlyIn(cfg)(r.roleName) ? {} : { branch: str(r.parsed.branch) }),
  });
  if (recorded.moved) showStage(s, r.task, recorded.state === "verified" ? "done" : `修复 #${r.w.attempt}`);
  return { ...recorded, conclusion: recorded.conclusion ?? conclusion };
}

/** 评审的判定只对它评的那个提交算数。要修的不用查：反正要改。没人改过代码的任务没有分支可查。 */
function conclusionFor(repo: string, cfg: Config, s: RunState, r: ReadResult, judged: Exclude<Judgement, "failed">, sha: string): Conclusion {
  const row = unitRow(readFileSync(`${storeDir(repo, r.runName)}/units.tsv`, "utf8"), r.task);
  if (judged === "fix" || !row || !changesCode(s, row.role ?? "", r.task, readOnlyIn(cfg))) return judged;
  const branch = branchAt(cfg, s, r.task, row, sha);
  if (branch === "moved") return "stale";
  return branch === "unknown" && judged === "pass" ? "unchecked" : judged;
}

/** 记账的结果打一行：任务现在什么状态，还差协调者做什么。 */
function printRecorded(r: (Recorded & { readonly conclusion?: Conclusion }) | undefined, runName: string, task: string): void {
  if (!r) return;
  const todo: Partial<Record<Conclusion, string>> = {
    stale: "评审之后分支上有新提交，这个结论作废：对最新的提交重新起评审",
    tainted: `评审者的目录被改过。是它改的就在干净的检出上重评；确认是别人改的，运行 orch accept ${runName} ${task} --reason "<谁改的>"`,
    unchecked: `找不到任务的分支，没法确认评的是不是最新的提交。核对以后运行 orch accept ${runName} ${task} --reason "<怎么核对的>"`,
    unverified: `补验完、或用户定了，运行 orch accept ${runName} ${task} --reason "<证据>"`,
    confirm: `确认没改行为，运行 orch accept ${runName} ${task} --reason "<为什么>"；改了就重评`,
  };
  process.stdout.write([
    `记账：${task} ${r.moved ? "改成" : "现在是"} ${r.state || "（不在 units.tsv 里）"}${r.archive ? `，结果另存在 ${r.archive}` : ""}`,
    ...(r.conclusion && todo[r.conclusion] ? [`下一步：${todo[r.conclusion]}`] : []),
  ].join("\n") + "\n");
}

/** 只读角色交了结果，看它的目录还是不是起跑时的样子。结果文件已经打出来了，对不上就返回清单。改过的（tainted）不能再信；只是读不了的（unchecked），读得到了再查。 */
function readonlyProblem(task: string, role: string, w: Worker | undefined): { readonly conclusion: "tainted" | "unchecked"; readonly message: string } | undefined {
  if (!w?.snapshot) return undefined;
  let after: Snapshot;
  try {
    after = snapshotAt(placeFor(loadConfig(repoRoot()), "", "", w.machine), w.worktree);
  } catch (e) {
    return { conclusion: "unchecked", message: [`任务 ${task} 的 ${role} 是只读角色，但它的目录现在读不了，没法核对它改没改东西，这份结论先别用。`, `目录：${w.worktree}`, `原因：${e instanceof Error ? e.message : String(e)}`].join("\n") };
  }
  const diff = diffSnapshots(w.snapshot, after);
  if (!diff) return undefined;
  return { conclusion: "tainted", message: [
    `任务 ${task} 的 ${role} 是只读角色，但它的目录和起跑时不一样，这份结论先别用。`,
    `目录：${w.worktree}`,
    ...(diff.headFrom !== diff.headTo ? [`HEAD：${diff.headFrom} → ${diff.headTo}`] : []),
    ...(diff.appeared.length > 0 ? [`跑的过程中新出现：${diff.appeared.join("、")}`] : []),
    ...(diff.vanished.length > 0 ? [`起跑时有、现在没了：${diff.vanished.join("、")}`] : []),
    "对照这份清单：是它改的，评审结论作废，在干净的检出上重评；改动落在仓库根目录的（调研直接跑在那里），拿去问用户，不要自己还原；是别人改的，结论照常用。",
  ].join("\n") };
}

/** 被评提交的 tree。在仓库里查，不依赖 worktree；提交号是 prepare 里查实过的全长，认不错。 */
function reviewedTree(place: Place, sha: string): string {
  return mustAt(place, ["git", "-C", place.repo, "rev-parse", `${sha}^{tree}`]);
}

/** 之前某一轮要修的条目的指纹。那一轮没有结果文件、格式不对、或者结论不是要修，就是空：空的不参与比较。 */
function earlierFingerprint(task: string, role: string, attempt: number, dir: string): string {
  const path = `${dir}/${resultName(task, role, attempt)}`;
  if (!existsSync(path)) return "";
  try {
    const earlier = judgeReview(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>);
    return typeof earlier === "string" || earlier.judgement !== "fix" ? "" : fixFingerprint(earlier);
  } catch {
    return "";
  }
}

/** 要修的结论出来后看两件事：是不是在打转，是不是到了轮数上限。是就退出 6，协调者按 failure.md 的「修复循环」换做法。 */
function fixLoopCheck(s: RunState, task: string, roleName: string, review: Review, dir: string): void {
  const rounds = (s.tasks[task]?.workers ?? []).filter((w) => w.role === roleName).sort((a, b) => a.attempt - b.attempt);
  const round = rounds.at(-1)?.attempt ?? rounds.length;
  const loop = detectLoop(
    // 同一个提交重评，上次又没得出「要修」（被环境挡住、结果不合格），不是打转：中间没有叫人修过
    rounds.slice(0, -1).map((w): Round => {
      const fingerprint = earlierFingerprint(task, roleName, w.attempt, dir);
      const askedFix = s.tracked ? w.recorded?.conclusion === "fix" : fingerprint !== "";
      return w.sha !== undefined && w.sha === rounds.at(-1)?.sha && !askedFix ? { tree: "", fingerprint: "" } : { tree: w.tree ?? "", fingerprint };
    }),
    { tree: rounds.at(-1)?.tree ?? "", fingerprint: fixFingerprint(review) },
  );
  if (round >= loadConfig(repoRoot()).defaults.max_review_rounds) {
    throw new Exit(6, `任务 ${task} 评审到上限了：这是第 ${round} 轮，max_review_rounds 就是这么多。不再派修复。剩下的要修的条目逐条裁定：值得修的另立任务，其余搁置或驳回，每条记进 decisions.tsv，并告诉用户`);
  }
  const escalate = "不要再照常派一轮修复。写一份新 brief，带上原 worker 试过什么、评审仍然要求的条目，起一个新 worker，模型升一档（orch spawn --model）；见 references/failure.md 的「修复循环」";
  if (loop?.kind === "oscillation") throw new Exit(6, `任务 ${task} 在打转：第 ${round} 轮的代码和第 ${loop.round} 轮完全一样，修了又绕回原样。${escalate}`);
  if (loop?.kind === "stagnation") throw new Exit(6, `任务 ${task} 在打转：第 ${round} 轮要修的条目和第 ${loop.round} 轮一模一样，连续两轮没动。${escalate}`);
}

/** 「第 2 条 真机上能打开」；旧账本没记验收点就只有编号。 */
function unverifiedLabel(n: number | undefined, acceptance: readonly string[]): string {
  if (n === undefined) return "（没写编号）";
  const text = acceptance[n - 1]?.replace(/\s+/g, " ");
  return text ? `第 ${n} 条 ${text}` : `第 ${n} 条`;
}

/** 评审结果后面跟一段 orch 的核对。协调者照这段行动：结论、要修的条目、留到收尾的 minor 都在这里，不用回去数 findings。 */
function printReview(review: Review, runName: string, task: string, file: string, acceptance: readonly string[], tracked: boolean, conclusion: Conclusion | undefined): void {
  const count = (sev: string) => [...review.fix, ...review.minor].filter((f) => f.severity === sev).length;
  const head: Record<Judgement, string> = { pass: "通过", fix: "要修", unverified: "有验收点没验", confirm: "待确认", blocked: "结论不算数", failed: "没评成" };
  process.stdout.write([
    `--- orch 核对 ${file} ---`,
    `结论：${conclusion !== undefined && ["stale", "unchecked", "tainted"].includes(conclusion) ? `评审说${head[review.judgement]}，但先不算数` : head[review.judgement]}。${review.why}。${!tracked && ["pass", "confirm"].includes(review.judgement) ? `${review.judgement === "confirm" ? "没改行为的，" : ""}ledger.tsv 记结论，orch stage ${runName} ${task} done。` : ""}`,
    ...(count("blocker") + count("major") + count("minor") > 0 ? [`条数：blocker ${count("blocker")}、major ${count("major")}、minor ${count("minor")}`] : []),
    ...(review.fix.length > 0 ? ["fix 文件里写这些（证据见结果文件的 findings）：", ...review.fix.map((f) => `  [${f.severity}] ${f.at ? `${f.at} ` : ""}${f.summary}`)] : []),
    ...(review.unverified ? ["没验的验收点：", ...review.unverified.map((u) => `  ${unverifiedLabel(u.n, acceptance)}：${u.reason}`)] : []),
    ...(review.minor.length > 0 ? ["followups.md 抄这些（任务、文件:行、一句话、来自哪份结果文件）：", ...review.minor.map((f) => `  ${task}\t${f.at || "-"}\t${f.summary}\t${file}`)] : []),
  ].join("\n") + "\n");
}

const USAGE = `orch：编排模式的固定步骤

  orch config                                   合并并校验配置，解析 skill 路径
  orch init <run> --mode <plan|auto|bypass>     建账本，定位空间，记下级别，给协调者 tab 改名
                                                （配置里有 defaults.mode、或账本里已有级别时可省略 --mode）
  orch mode <run> <plan|auto|bypass>            中途换级别
  orch plan <run>                               校验 .orch/<run>/plan.toml，把新任务追加进 units.tsv；有问题时一次列全
  orch ready <run>                              各状态有几个任务、现在能起哪些、哪些在等谁（依赖没到 verified，或在跑的任务在改同一批文件）
  orch spawn <run> <task> <role> --brief <文件> [--title <短名>] [--base <ref>] [--sha <sha>] [--task-brief <任务 brief>] [--skill <名>]... [--on <机器>] [--model <名>] [--effort <档>] [--allow-overlap] [--retry]
                                                建 worktree、起 worker、命名、等就绪、发任务；--model / --effort 只换这一个 worker；
                                                result = "review" 的角色必须带 --sha 和 --task-brief：任务 brief 的验收点由 orch 抽出来附给 worker；
                                                按计划拦：依赖没到 verified、或在跑的任务在改同一批文件就不起（后者只拦会改文件的角色，带 --allow-overlap 放行）；
                                                评审轮数到了 max_review_rounds 就拒绝再起；
                                                起来以后把任务记成 running（评审是 review）；--retry 表示上次失败了重派，attempts 加一
  orch deliver <run> <task> <role> --brief <文件>  对话框处理完后补发任务
  orch stage <run> <task> <阶段|done|failed>     改 tab 名（done 时收起 tab）
  orch result <run> <task> <role>               读这个角色最新一轮的结果文件并核对格式；远程 worker 写错机器时指出来；
                                                评审结果先逐条核对验收点、提交号和证据，不合格退出 1；
                                                合格的后面跟 orch 判的结论（通过 / 要修 / 有验收点没验 / 待确认 / 结论不算数 / 没评成）；
                                                把结论记进 ledger.tsv，通过的记成 verified，要修的记成 fixing；新内容另存进 results/history/；
                                                只读角色（read_only）改了目录时退出码 4，结论作废；
                                                评审要修、而且在打转或到了轮数上限时退出码 6，照提示换做法
  orch accept <run> <task> --reason <依据>      orch 不敢自己判通过的（补验完的、只做了类型检查的、评审标错了的、调研），由你确认成 verified
  orch mark <run> <task> <landed|failed|abandoned|fixing>
                                                已合并 / 熔断 / 放弃 / 改判成要修，记进 units.tsv
  orch clean <run> [--dry-run]                  关 worker、删干净的 worktree

退出码：0 成功；1 错误；2 worker 卡在对话框（按提示处理）；3 未就绪或送达未确认；4 只读角色改了目录，或目录核对不了；
        5 在 worker 里运行（worker 不向下派工）；6 修复在打转，或评审到了轮数上限；64 参数错误`;

const COMMANDS: Record<string, { readonly run: (args: Args) => void; readonly spec: ArgSpec }> = {
  config: { run: cmdConfig, spec: { pos: 0 } },
  init: { run: cmdInit, spec: { pos: 1, opts: ["mode"] } },
  mode: { run: cmdMode, spec: { pos: 2 } },
  plan: { run: cmdPlan, spec: { pos: 1 } },
  ready: { run: cmdReady, spec: { pos: 1 } },
  spawn: { run: cmdSpawn, spec: { pos: 3, opts: ["brief", "title", "base", "sha", "task-brief", "skill", "on", "model", "effort"], bools: ["allow-overlap", "retry"] } },
  deliver: { run: cmdDeliver, spec: { pos: 3, opts: ["brief", "skill", "on"] } },
  stage: { run: cmdStage, spec: { pos: 3 } },
  result: { run: cmdResult, spec: { pos: 3 } },
  accept: { run: cmdAccept, spec: { pos: 2, opts: ["reason"] } },
  mark: { run: cmdMark, spec: { pos: 3 } },
  clean: { run: cmdClean, spec: { pos: 1, bools: ["dry-run"] } },
};

export function main(argv: readonly string[], env: Record<string, string | undefined> = process.env): number {
  const refused = workerRefusal(env);
  if (refused) {
    process.stderr.write(`orch: ${refused}\n`);
    return 5;
  }
  const [cmd, ...rest] = argv;
  const command = cmd ? COMMANDS[cmd] : undefined;
  if (!command) { process.stdout.write(USAGE + "\n"); return cmd && cmd !== "help" && cmd !== "--help" ? 64 : 0; }
  try {
    command.run(parseArgs(rest, command.spec));
    return 0;
  } catch (e) {
    process.stderr.write(`orch ${cmd}: ${e instanceof Error ? e.message : String(e)}\n`);
    if (e instanceof UsageError) return 64;
    return e instanceof Exit ? e.code : 1;
  }
}
