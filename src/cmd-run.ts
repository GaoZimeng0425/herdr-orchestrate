import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Args } from "./args";
import { answersFor, mustBeOwnLedger } from "./asks";
import { mainLine } from "./base";
import { resolveRole, resolveSkills, type Config } from "./config";
import { DESIGN_TEMPLATE, designHold, parseDepth, type DesignState } from "./design";
import { Exit, HOME, loadConfig, loadPlan, loadUnits, need, planProblems, repoRoot, skillsAt, stopLine, unitsText } from "./context";
import { deciding, limitOf, occupied, startingIn, withStarting } from "./gate";
import { hintsFor } from "./hints";
import { LEDGER_HEADER } from "./ledger";
import { replaceFile, withLock } from "./lock";
import { landingFor, parseRunMode, pickRunMode } from "./mode";
import { nextStep } from "./next-step";
import { coordinatorTitle, tabTitle } from "./naming";
import { BUSY_STATES, DONE_STATES, FINAL, UNITS_HEADER, overlapsIn, parsePlan, parseUnits, readinessOf, unitsLine } from "./plan";
import { checkMachine, mustAt, placeFor, runAt } from "./remote";
import { loadState, saveState, storeDir, updateState, type RunState } from "./state";
import { json, must, run } from "./sys";
import { finalDirTask, foreignIn, strayTasks, verifyingIn, wholeOf, wholeVerified } from "./whole";
import { findHome, rename, showStage, type LsSpace } from "./window";

// 整个编排的命令：配置、建账本、换级别、读计划、看进度、改 tab 名、收尾。

function coordinatorAddress(): string {
  return need(process.env.HC_TERMINAL_ID, "环境变量 HC_TERMINAL_ID（协调者必须跑在 hc 终端里）");
}

function ensureFile(path: string, content: string): void {
  if (!existsSync(path)) writeFileSync(path, content);
}

export function cmdConfig(): void {
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const roles = Object.fromEntries(Object.keys(cfg.roles).map((name) => {
    const r = resolveRole(cfg, name);
    return [name, { ...r, required: resolveSkills(r.skills, repo, HOME, existsSync), optional: resolveSkills(r.optional_skills, repo, HOME, existsSync) }];
  }));
  const coordinator = resolveSkills(cfg.coordinator.skills, repo, HOME, existsSync);
  const machines = checkMachines(cfg);
  process.stdout.write(JSON.stringify({ asks: cfg.asks, hints: hintsFor(cfg), defaults: cfg.defaults, roles, coordinator, machines }, null, 2) + "\n");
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

function runModeArg<T>(pick: () => T): T {
  try {
    return pick();
  } catch (e) {
    throw new Exit(64, e instanceof Error ? e.message : String(e));
  }
}

/** 换了协调者：还没交结果的 worker 多半跟着原来的终端一起结束了，记下来，以后重派不算它失败。 */
const cutOff = (tasks: RunState["tasks"]): RunState["tasks"] => Object.fromEntries(Object.entries(tasks).map(([id, t]) =>
  [id, { ...t, workers: t.workers.map((w) => (w.owes === undefined || w.closed ? w : { ...w, cut: true })) }]));

/** 浅换成深：之前定的有些没给用户看过，要重新过一遍。版本指纹留着，才说得出哪些变了。 */
function designAfter(before: DesignState | undefined, depth: DesignState["depth"] | undefined): DesignState | undefined {
  if (depth === undefined) return before;
  const reopen = before?.depth === "light" && depth === "deep" && before.settled;
  return { ...before, depth, ...(reopen ? { settled: { ...reopen, whole: "" } } : {}) };
}

export function cmdInit(args: Args): void {
  const { pos, opt } = args;
  const runName = need(pos[0], "run 名");
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const dir = storeDir(repo, runName);
  mustBeOwnLedger(repo, runName);
  const prev = existsSync(`${dir}/run.json`) ? loadState(repo, runName) : null;
  const picked = runModeArg(() => pickRunMode(opt.mode?.[0], prev?.mode, cfg.defaults.mode));
  const asked = opt.design?.[0];
  const depth = asked === undefined ? undefined : runModeArg(() => parseDepth(asked));
  // 加这项之前建的账本不问，也不拦
  const projectCommand = answersFor(cfg, { modeSource: picked?.source, command: opt["project-command"]?.[0], before: prev?.projectCommand, designOpen: prev === null && depth === undefined });
  // 哪儿都没定级别的，上一行已经报错退出了
  const { mode, source: modeSource } = picked!;
  mkdirSync(`${dir}/briefs`, { recursive: true });
  mkdirSync(`${dir}/results`, { recursive: true });
  const exclude = `${must(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"])}/info/exclude`;
  const excludeText = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!excludeText.split("\n").includes(".orch/")) appendFileSync(exclude, (excludeText.endsWith("\n") || !excludeText ? "" : "\n") + ".orch/\n");
  ensureFile(`${dir}/standing.md`, "1. worker 只提交到自己的分支，不 push、不删 worktree，除非 brief 写明要先合并哪几个提交，否则不合并；落地由协调者负责。\n2. 只改 brief 的 SCOPE 允许的路径。\n");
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
    // 只在建账本时记：再运行 init 时主线可能已经有这轮的代码了。旧账本不补，补了也是错的
    const start = now ? now.start : mainLine(placeFor(cfg, repo, HOME, undefined)).sha;
    const design = designAfter(now?.design, depth);
    const next: RunState = { ...(start ? { start } : {}), ...(projectCommand ? { projectCommand } : {}), ...(design ? { design } : {}), ...(now?.starting ? { starting: now.starting } : {}), ...(now?.final ? { final: now.final } : {}), ...(now?.verifying ? { verifying: now.verifying } : {}), run: runName, repo, space: home.space, coordinator, mode: modeSource === "flag" ? mode : now?.mode ?? mode, planned: now ? now.planned : false, tracked: now ? now.tracked : true, tasks: now && now.coordinator !== coordinator ? cutOff(now.tasks) : now?.tasks ?? {} };
    saveState(next);
    return next;
  });
  const { planned } = saved;
  if (saved.design) ensureFile(`${dir}/design.md`, DESIGN_TEMPLATE);
  const renamed = rename("tab", home.tab, coordinatorTitle(runName, mode));
  process.stdout.write(JSON.stringify({ store: dir, space: home.space, coordinator, mode, modeSource, design: saved.design?.depth ?? null, planned, landing: landingFor(mode, cfg.defaults.landing), tabRenamed: renamed }) + "\n");
}

/** 用户中途换级别：从下一个决定起按新级别，账本和协调者 tab 名同步改。 */
export function cmdMode(args: Args): void {
  const { pos } = args;
  const [runName, value] = [need(pos[0], "run"), need(pos[1], "级别（plan / auto / bypass）")];
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const mode = runModeArg(() => parseRunMode(value));
  updateState(repo, runName, (now) => ({ ...now, mode }));
  const renamed = rename("tab", findHome(s.coordinator).tab, coordinatorTitle(runName, mode));
  process.stdout.write(JSON.stringify({ run: runName, from: s.mode ?? null, mode, landing: landingFor(mode, loadConfig(repo).defaults.landing), tabRenamed: renamed }) + "\n");
}

/** 读计划、校验，把计划里新出现的任务追加进 units.tsv。已有的行不动。 */
export function cmdPlan(args: Args): void {
  const runName = need(args.pos[0], "run 名");
  const repo = repoRoot();
  loadState(repo, runName);
  const dir = storeDir(repo, runName);
  const path = `${dir}/plan.toml`;
  if (!existsSync(path)) throw new Exit(1, `没有找到计划 ${path}：把任务写进这个文件（格式见 references/store.md），再运行 orch plan ${runName}`);
  const cfg = loadConfig(repo);
  const parsed = parsePlan(readFileSync(path, "utf8"), cfg.roles);
  if ("problems" in parsed) throw new Exit(1, planProblems(path, parsed.problems, "改完再运行一次"));
  const plan = parsed.plan;
  const unitsPath = `${dir}/units.tsv`;
  const added = withLock(dir, () => {
    const before = existsSync(unitsPath) ? readFileSync(unitsPath, "utf8") : "";
    const have = new Set(parseUnits(before).map((u) => u.id));
    // 不分大小写：macOS 上 Final 和 final 是同一个分支、同一个目录。早就登记了的不拦
    const taken = plan.tasks.filter((t) => [FINAL, finalDirTask(cfg, runName).toLowerCase()].includes(t.id.toLowerCase()) && (!have.has(t.id) || loadState(repo, runName).final));
    if (taken.length > 0) throw new Exit(1, planProblems(path, taken.map((t) => `任务 ${t.id}：这个名字留给整体验证用（orch verify），换一个 id`), "改完再运行一次"));
    const fresh = plan.tasks.filter((t) => !have.has(t.id));
    if (fresh.length > 0) replaceFile(unitsPath, (before === "" ? `${UNITS_HEADER}\n` : before.endsWith("\n") ? before : `${before}\n`) + `${fresh.map(unitsLine).join("\n")}\n`);
    return fresh;
  });
  const s = updateState(repo, runName, (now) => ({ ...now, planned: true }));
  const undesigned = plan.tasks.filter((t) => plan.writers.has(t.id) && designHold(s, t.id)).map((t) => t.id);
  const overlaps = overlapsIn(plan);
  const checks = new Set(plan.tasks.filter((t) => plan.writers.has(t.id)).map((t) => t.verify)).size;
  process.stdout.write([
    `计划通过：${plan.tasks.length} 个任务，${plan.acceptance.length} 条整体验收标准都有任务认领。${added.length > 0 ? `往 units.tsv 追加了 ${added.map((t) => t.id).join("、")}。` : "units.tsv 里都有了。"}`,
    ...(overlaps.length > 0 ? [
      "这些任务没有依赖关系、又改同一批文件，会一前一后跑，后起的接在先做完的代码上。orch ready 会排好，不用改计划；确认要让它们同时改，在后起的那个上带 --allow-overlap：",
      ...overlaps.map((o) => `  ${o.a} 和 ${o.b}：${o.paths.join("、")}`),
    ] : []),
    ...(!plan.verify && checks > 1 ? [`没写总的 verify：整体验证会把 ${checks} 条任务的 verify 逐个跑，它们都盖到的测试就跑 ${checks} 遍。有重叠的，在计划最上面写一条总的 verify（见 store.md）。`] : []),
    undesigned.length > 0
      ? `下一步：定技术方案（见 references/design.md）。${undesigned.join("、")} 都要在 design.md 的「各任务」里有一节，再运行 orch design ${runName}，才起得了。`
      : "下一步：补全 standing.md，然后 orch ready 看现在能起哪些。",
  ].join("\n") + "\n");
}

/** 现在能起哪些、哪些在等谁。只读 units.tsv 的 state 和计划，不改任何东西。 */
export function cmdReady(args: Args): void {
  const runName = need(args.pos[0], "run 名");
  const repo = repoRoot();
  const plan = loadPlan(repo, runName);
  const cfg = loadConfig(repo);
  const s = loadState(repo, runName);
  const units = withStarting(loadUnits(repo, runName), startingIn(s));
  const table = unitsText(repo, runName);
  const busy = occupied(cfg, s, table);
  // 旧账本照旧只数总数：它的状态是手工记的，分不清在哪台
  const places = [undefined, ...(s.tracked ? Object.keys(cfg.machines) : [])].map((machine) => {
    const count = s.tracked ? busy.filter((o) => o.machine === machine).length : units.filter((u) => BUSY_STATES.includes(u.state)).length;
    return { name: machine ?? "本机", count, limit: limitOf(cfg, machine), full: count >= limitOf(cfg, machine) };
  });
  const full = places.every((p) => p.full);
  const load = places.length === 1
    ? `在跑 ${places[0]!.count} 个，上限 ${places[0]!.limit}${full ? "，已经满了，等有任务到 verified 再起" : ""}。`
    : `在跑：${places.map((p) => `${p.name} ${p.count}/${p.limit}${p.full ? "（满了）" : ""}`).join("、")}。`;
  const deciders = s.tracked ? units.filter((u) => deciding(s, u.id, u.state)).map((u) => u.id) : [];
  // 整体验证不占名额，单独说
  const toDecide = deciders.filter((id) => !(id === FINAL && s.final));
  const finalWaits = toDecide.length < deciders.length;
  const stuck = units.flatMap((u) => { const next = nextStep(cfg, s, table, u.id); return next ? [`  ${u.id}（${u.state}）  ${next}`] : []; });
  const stop = stopLine(repo, runName);
  const can: string[] = [];
  const waits: string[] = [];
  const outside: string[] = [];
  for (const u of units) {
    if (DONE_STATES.includes(u.state) || ["failed", "abandoned"].includes(u.state) || BUSY_STATES.includes(u.state)) continue;
    const r = readinessOf(plan, units, u.id, false);
    const hold = plan.writers.has(u.id) ? designHold(s, u.id) : undefined;
    if (r === undefined) outside.push(u.id);
    else if (hold) waits.push(`  ${u.id}  ${hold}`);
    else if (r.state === "ready") can.push(`  ${u.id}`);
    else waits.push(`  ${u.id}  ${r.why}`);
  }
  const mine = units.filter((u) => !(u.id === FINAL && s.final));
  const { unlisted } = strayTasks(cfg, plan, units);
  const ended = unlisted.length === 0 && mine.every((u) => [...DONE_STATES, "failed", "abandoned"].includes(u.state)) && mine.some((u) => plan.writers.has(u.id) && DONE_STATES.includes(u.state));
  const ledger = s.tracked ? readFileSync(`${storeDir(repo, runName)}/ledger.tsv`, "utf8") : "";
  const whole = s.tracked && s.planned && ended && !wholeVerified(placeFor(cfg, repo, HOME, undefined), s, plan, units, ledger);
  const open = mine.filter((u) => u.state === "verified" && plan.writers.has(u.id)).map((u) => u.id);
  const toLand = s.final?.sha && s.mode && open.length > 0 && landingFor(s.mode, cfg.defaults.landing) === "full"
    ? [`下一步落地：按 landing.md「full」把 ${s.final.branch}（${s.final.sha.slice(0, 12)}）合进主线，再把 ${open.join("、")} 记成 landed。`] : [];
  const counts = [...Map.groupBy(mine, (u) => u.state)].map(([state, us]) => `${state} ${us.length}`);
  process.stdout.write([
    `共 ${mine.length} 个任务：${counts.join("、")}。`,
    load,
    ...(stop ? [`standing.md 顶上写着「${stop}」，现在不起新的。修好原因就删掉那一行。`] : []),
    ...(toDecide.length > 0 ? [`等确认的先处理，它们占着名额：${toDecide.join("、")}。`] : []),
    ...(finalWaits ? ["整体验证的评审等你确认。"] : []),
    ...(stuck.length > 0 ? ["等你动手，不做就一直占着名额：", ...stuck] : []),
    ...(unlisted.length > 0 ? [`计划里新加的还没登记，先运行 orch plan ${runName}：${unlisted.join("、")}`] : []),
    ...(s.tracked && s.planned && s.final && ended && !whole ? ["整体验证通过了。", ...toLand, ...wholeOf(placeFor(cfg, repo, HOME, undefined), plan, units, ledger).notes.map((n) => `  注意：${n}`)] : []),
    ...(whole ? [`任务都有结局了：运行 orch verify ${runName}，合到一起再验一次。`] : []),
    ...(can.length > 0 ? [`现在可以起${full ? "（等腾出名额）" : ""}：`, ...can] : ["现在没有可以起的。"]),
    ...(waits.length > 0 ? ["等着：", ...waits] : []),
    ...(outside.length > 0 ? [`不在计划里，不查依赖和文件：${outside.join("、")}`] : []),
  ].join("\n") + "\n");
}

export function cmdStage(args: Args): void {
  const { pos } = args;
  const [runName, task, stage] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "阶段（文字，或 done / failed）")];
  const s = loadState(repoRoot(), runName);
  const t = s.tasks[task];
  if (!t?.tab) throw new Exit(1, `任务 ${task} 还没有 tab`);
  const ok = showStage(s, task, stage);
  process.stdout.write(JSON.stringify({ tab: t.tab, name: tabTitle(task, t.title, stage), renamed: ok }) + "\n");
}

export function cmdClean(args: Args): void {
  const { pos, bool } = args;
  const runName = need(pos[0], "run");
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const dry = bool.has("dry-run");
  if (!dry && verifyingIn(s)) throw new Exit(1, `orch verify 还在跑（进程 ${verifyingIn(s)}），等它跑完再清理`);
  const workers = Object.values(s.tasks).flatMap((t) => t.workers);
  if (!dry) workers.forEach((w) => { run(["hc", "kill", w.address]); run(["hc", "rm", w.address]); });
  const cfg = loadConfig(repo);
  // 整体验证合出来的目录也收掉，分支留着
  const extra = s.final ? [{ machine: undefined, mode: "branch", worktree: s.final.worktree }] : [];
  const places = [...workers, ...extra];
  // 验证命令自己留下的东西不用问用户
  const isFinal = (d: string) => d === s.final?.worktree;
  const machines = [...new Set(places.map((w) => w.machine))];
  const perMachine = machines.map((machine) => {
    const place = placeFor(cfg, repo, HOME, machine);
    const dirs = [...new Set(places.filter((w) => w.machine === machine && w.mode !== "none" && w.mode !== "task").map((w) => w.worktree))]
      .filter((d) => runAt(place, ["test", "-e", d]).code === 0);
    const dirty = dirs.map((d) => ({ machine: machine ?? null, dir: d, changes: isFinal(d) ? foreignIn(place, s.final!).join("\n") : runAt(place, ["git", "-C", d, "status", "--porcelain"]).out })).filter((x) => x.changes);
    const removable = dirs.filter((d) => !dirty.some((x) => x.dir === d));
    if (!dry) { removable.forEach((d) => mustAt(place, ["git", "-C", place.repo, "worktree", "remove", ...(isFinal(d) ? ["--force"] : []), d])); runAt(place, ["git", "-C", place.repo, "worktree", "prune"]); }
    return { removed: removable.map((d) => (machine ? `${machine}:${d}` : d)), dirty };
  });
  const dirty = perMachine.flatMap((x) => x.dirty);
  process.stdout.write(JSON.stringify({ dryRun: dry, terminals: workers.map((w) => w.address), removed: perMachine.flatMap((x) => x.removed), kept: dirty }, null, 2) + "\n");
  if (dirty.length > 0) throw new Exit(1, "有未提交改动的 worktree 没删，见 kept；先问用户怎么处理");
}
