import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { homedir } from "node:os";
import { parseConfig, resolveRole, resolveSkills, type Config } from "./config";
import { fill, terminalName, tabTitle, paneTitle, coordinatorTitle } from "./naming";
import { landingFor, parseRunMode, pickRunMode, type RunMode } from "./mode";
import { foreignResultPaths, pickResult, resultName } from "./results";
import { acceptanceItems } from "./brief";
import { reviewProblems } from "./review";
import { buildMessage } from "./message";
import { run, must, json } from "./sys";
import { readiness, launchArgv, type TerminalInfo } from "./ready";
import { adoptIds, coordinatorAddress as replyAddress, splitId } from "./machine";
import { checkMachine, existingFiles, mustAt, placeFor, runAt, type Place } from "./remote";
import { loadState, saveState, storeDir, withTask, withWorker, type RunState, type Worker } from "./state";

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

function flags(args: readonly string[]): { pos: string[]; opt: Record<string, string[]>; bool: Set<string> } {
  const pos: string[] = [];
  const opt: Record<string, string[]> = {};
  const bool = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) { pos.push(a); continue; }
    const key = a.slice(2);
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) { bool.add(key); continue; }
    opt[key] = [...(opt[key] ?? []), next];
    i++;
  }
  return { pos, opt, bool };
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

function cmdConfig(args: readonly string[]): void {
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
  void args;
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

function runModeArg(pick: () => RunMode | undefined): RunMode | undefined {
  try {
    return pick();
  } catch (e) {
    throw new Exit(64, e instanceof Error ? e.message : String(e));
  }
}

function cmdInit(args: readonly string[]): void {
  const { pos, opt } = flags(args);
  const runName = need(pos[0], "run 名");
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const dir = storeDir(repo, runName);
  const prev = existsSync(`${dir}/run.json`) ? loadState(repo, runName) : null;
  const mode = runModeArg(() => pickRunMode(opt.mode?.[0], prev?.mode, cfg.defaults.mode));
  if (!mode) throw new Exit(64, "缺少 --mode plan|auto|bypass：先在定框时问用户选哪一级（见 references/modes.md）");
  mkdirSync(`${dir}/briefs`, { recursive: true });
  mkdirSync(`${dir}/results`, { recursive: true });
  const exclude = `${must(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"])}/info/exclude`;
  const excludeText = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!excludeText.split("\n").includes(".orch/")) appendFileSync(exclude, (excludeText.endsWith("\n") || !excludeText ? "" : "\n") + ".orch/\n");
  ensureFile(`${dir}/standing.md`, "1. worker 只提交到自己的分支，不 push、不合并、不删 worktree；落地由协调者负责。\n2. 只改 brief 的 SCOPE 允许的路径。\n");
  ensureFile(`${dir}/units.tsv`, "id\ttitle\trole\tdeps\tstate\tbranch\tworktree\tterminal\tattempts\tbrief\n");
  ensureFile(`${dir}/ledger.tsv`, "task\tbranch\thead_sha\tverdict\tby\tevidence\n");
  ensureFile(`${dir}/gates.md`, "# 待拍板\n");
  ensureFile(`${dir}/followups.md`, "# 留到收尾修的 minor\n");
  const coordinator = coordinatorAddress();
  const home = findHome(coordinator);
  saveState({ run: runName, repo, space: home.space, coordinator, mode, tasks: prev?.tasks ?? {} });
  const renamed = rename("tab", home.tab, coordinatorTitle(runName, mode));
  process.stdout.write(JSON.stringify({ store: dir, space: home.space, coordinator, mode, landing: landingFor(mode, cfg.defaults.landing), tabRenamed: renamed }) + "\n");
}

/** 用户中途换级别：从下一个决定起按新级别，账本和协调者 tab 名同步改。 */
function cmdMode(args: readonly string[]): void {
  const { pos } = flags(args);
  const [runName, value] = [need(pos[0], "run"), need(pos[1], "级别（plan / auto / bypass）")];
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const mode = runModeArg(() => parseRunMode(value));
  saveState({ ...s, mode });
  const renamed = rename("tab", findHome(s.coordinator).tab, coordinatorTitle(runName, mode));
  process.stdout.write(JSON.stringify({ run: runName, from: s.mode ?? null, mode, landing: landingFor(mode, loadConfig(repo).defaults.landing), tabRenamed: renamed }) + "\n");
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

function deliver(s: RunState, task: string, w: Worker, briefPath: string, skills: readonly string[], rules: string, via: string | undefined): RunState {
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
  const next = withWorker(s, task, { ...w, delivered: true });
  saveState(next);
  return next;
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
function reviewTarget(place: Place, opt: Record<string, string[]>): { readonly sha: string; readonly acceptance: readonly string[] } {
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

function prepare(args: readonly string[], phase: "spawn" | "deliver") {
  const { pos, opt } = flags(args);
  const [runName, task, roleName] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "role")];
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const role = resolveRole(cfg, roleName);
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
  const foreign = foreignResultPaths(readFileSync(briefPath, "utf8"));
  if (foreign.length > 0) throw new Exit(1, `brief 里自己写了结果文件路径：${foreign.join(", ")}。结果路径由 orch 写进 REPORT 段（按轮次分开），从 brief 里删掉它`);
  // 按评审校验的角色：提交号和验收点记进账本、附给 worker；放在最后，它要去 worker 那台的仓库里查提交。
  // 补发的是同一个 worker，用账本里记着的，不再要参数：卡在对话框时给的补发命令只带 --brief
  const review = role.result === "review" && phase === "spawn" ? reviewTarget(place, opt) : undefined;
  return { runName, task, roleName, repo, cfg, role, state, prevTask, place, skills: skills.paths, rules: readFileSync(rulesPath, "utf8"), briefPath, opt, review };
}

function cmdSpawn(args: readonly string[]): void {
  const p = prepare(args, "spawn");
  const { state: state0, prevTask, place } = p;
  const title = p.opt.title?.[0] ?? prevTask?.title ?? need(undefined, "--title <任务短名>（第一次起这个任务时必填）");
  const attempt = (prevTask?.workers.filter((w) => w.role === p.roleName).length ?? 0) + 1;
  const vars = { repo: basename(p.repo), task: p.task, run: p.runName, role: p.roleName };
  const baseDir = resolve(place.repo, fill(p.cfg.defaults.worktree_dir, vars));
  const dir = p.role.worktree === "none" ? place.repo
    : p.role.worktree === "detached" ? `${baseDir}-${p.roleName}${attempt > 1 ? `-${attempt}` : ""}`
    : baseDir;
  makeWorktree(place, p.role.worktree, dir, fill(p.cfg.defaults.branch, vars), p.opt.base?.[0], p.opt.sha?.[0]);

  // tab 属于某台机器的空间，换了机器就不能沿用
  const reusable = prevTask?.tab && splitId(prevTask.tab).machine === place.machine && tabAlive(prevTask.tab);
  const liveTab = reusable ? prevTask.tab : undefined;
  const space = place.space ?? state0.space;
  const labels = ["--label", `herdr.space=${space}`, ...(liveTab ? ["--label", `herdr.tab=${splitId(liveTab).id}`] : [])];
  const on = place.machine ? ["--on", place.machine] : [];
  const name = terminalName(p.runName, p.task, attempt > 1 ? `${p.roleName}${attempt}` : p.roleName);
  const launched = json<{ address: string }>(["hc", "run", "--bg", "--json", ...on, "--name", name, "--cwd", dir, ...labels,
    "--label", `orch.run=${p.runName}`, "--label", `orch.task=${p.task}`, "--label", `orch.role=${p.roleName}`, "--", ...launchArgv(place.shell ?? (process.env.SHELL || "/bin/zsh"), p.role.command)]);
  const adopt = adoptIds(launched.address);
  const tab = liveTab ?? adopt.tab;
  const worker: Worker = { role: p.roleName, attempt, address: launched.address, worktree: dir, mode: p.role.worktree, delivered: false, machine: place.machine, ...(p.review ?? {}) };
  const state1 = withWorker(withTask(state0, p.task, { title, tab, workers: prevTask?.workers ?? [] }), p.task, worker);
  saveState(state1);
  rename("tab", tab, tabTitle(p.task, title, paneTitle(p.roleName, attempt)));
  rename("pane", adopt.pane, paneTitle(p.roleName, attempt));
  deliver(state1, p.task, worker, p.briefPath, p.skills, p.rules, place.via);
  process.stdout.write(JSON.stringify({ address: launched.address, name, machine: place.machine ?? null, worktree: dir, tab, delivered: true }) + "\n");
}

function cmdDeliver(args: readonly string[]): void {
  const p = prepare(args, "deliver");
  const s = p.state;
  const w = [...(s.tasks[p.task]?.workers ?? [])].reverse().find((x) => x.role === p.roleName);
  if (!w) throw new Exit(1, `任务 ${p.task} 没有 ${p.roleName} worker`);
  if (w.delivered) throw new Exit(1, `${w.address} 的任务已经送达过，不重发；要追加内容用 hc send`);
  if (w.machine !== p.place.machine) throw new Exit(1, `${w.address} 在 ${w.machine ?? "本机"}，与 --on 不一致`);
  deliver(s, p.task, w, p.briefPath, p.skills, p.rules, p.place.via);
  process.stdout.write(JSON.stringify({ address: w.address, delivered: true }) + "\n");
}

function cmdStage(args: readonly string[]): void {
  const { pos } = flags(args);
  const [runName, task, stage] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "阶段（文字，或 done / failed）")];
  const s = loadState(repoRoot(), runName);
  const t = s.tasks[task];
  if (!t?.tab) throw new Exit(1, `任务 ${task} 还没有 tab`);
  const ok = rename("tab", t.tab, tabTitle(task, t.title, stage));
  if (stage === "done") run(["herdr-app", "do", "tab.settle", "--id", t.tab]);
  process.stdout.write(JSON.stringify({ tab: t.tab, name: tabTitle(task, t.title, stage), renamed: ok }) + "\n");
}

function cmdClean(args: readonly string[]): void {
  const { pos, bool } = flags(args);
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
function cmdResult(args: readonly string[]): void {
  const { pos } = flags(args);
  const [runName, task, roleName] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "role")];
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const dir = `${storeDir(repo, runName)}/results`;
  const w = [...(s.tasks[task]?.workers ?? [])].reverse().find((x) => x.role === roleName);
  const found = pickResult(task, roleName, w?.attempt, existsSync(dir) ? readdirSync(dir) : []);
  if (found) {
    const text = readFileSync(`${dir}/${found}`, "utf8");
    let result: unknown;
    try { result = JSON.parse(text); } catch { throw new Exit(1, `结果文件不是合法 JSON：${dir}/${found}`); }
    // 升级前起的评审 worker 没附验收点（账本里没有这一项），它的结果内容不查，和升级前一样
    const cfg = loadConfig(repo);
    if (w?.acceptance && resolveRole(cfg, roleName).result === "review") {
      const place = placeFor(cfg, repo, HOME, w.machine);
      const problems = reviewProblems(result, { acceptance: w.acceptance, sha: w.sha, fullSha: (sha) => fullShaAt(place, sha) });
      if (problems.length > 0) {
        throw new Exit(1, [
          `评审结果不合格，不能拿它裁定（${found}）：`,
          ...problems.map((x) => `- ${x}`),
          `打回重评：orch spawn ${runName} ${task} ${roleName} --sha ${w.sha?.slice(0, 12) ?? "<提交>"} --task-brief <任务 brief> --brief <新的评审 brief>`,
        ].join("\n"));
      }
    }
    process.stdout.write(text.endsWith("\n") ? text : text + "\n");
    return;
  }
  const path = `${dir}/${w ? resultName(task, roleName, w.attempt) : `${task}-${roleName}-<轮次>.json`}`;
  const strayAt = w?.machine && runAt(placeFor(loadConfig(repo), repo, HOME, w.machine), ["test", "-f", path]).code === 0;
  const hint = strayAt
    ? `它写到了 ${w.machine} 本地的同名路径。让它补写：hc send ${w.address} "${task} 指令: 结果文件要用 hc file write --on <协调者机器> 写回协调者机器，见 REPORT"`
    : "worker 还没写；hc read 看它的屏幕";
  throw new Exit(1, `结果文件不在本机：${path}\n${hint}`);
}

const USAGE = `orch：编排模式的固定步骤

  orch config                                   合并并校验配置，解析 skill 路径
  orch init <run> --mode <plan|auto|bypass>     建账本，定位空间，记下级别，给协调者 tab 改名
                                                （配置里有 defaults.mode、或账本里已有级别时可省略 --mode）
  orch mode <run> <plan|auto|bypass>            中途换级别
  orch spawn <run> <task> <role> --brief <文件> [--title <短名>] [--base <ref>] [--sha <sha>] [--task-brief <任务 brief>] [--skill <名>]... [--on <机器>]
                                                建 worktree、起 worker、命名、等就绪、发任务。
                                                result = "review" 的角色必须带 --sha 和 --task-brief：任务 brief 的验收点由 orch 抽出来附给 worker
  orch deliver <run> <task> <role> --brief <文件>  对话框处理完后补发任务
  orch stage <run> <task> <阶段|done|failed>     改 tab 名（done 时收起 tab）
  orch result <run> <task> <role>               读这个角色最新一轮的结果文件；远程 worker 写错机器时指出来；
                                                评审结果逐条核对验收点、提交号和证据，不合格退出 1
  orch clean <run> [--dry-run]                  关 worker、删干净的 worktree

退出码：0 成功；1 错误；2 worker 卡在对话框（按提示处理）；3 未就绪或送达未确认；64 参数错误`;

const COMMANDS: Record<string, (args: readonly string[]) => void> = {
  config: cmdConfig, init: cmdInit, mode: cmdMode, spawn: cmdSpawn, deliver: cmdDeliver, stage: cmdStage, result: cmdResult, clean: cmdClean,
};

export function main(argv: readonly string[]): number {
  const [cmd, ...rest] = argv;
  const fn = cmd ? COMMANDS[cmd] : undefined;
  if (!fn) { process.stdout.write(USAGE + "\n"); return cmd && cmd !== "help" && cmd !== "--help" ? 64 : 0; }
  try {
    fn(rest);
    return 0;
  } catch (e) {
    process.stderr.write(`orch ${cmd}: ${e instanceof Error ? e.message : String(e)}\n`);
    return e instanceof Exit ? e.code : 1;
  }
}
