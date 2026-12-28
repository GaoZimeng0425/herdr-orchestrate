import type { Config } from "./config";
import { isReview, loadPlan, unitsText } from "./context";
import { Exit, type Failure } from "./errors";
import { DECIDING, unitRow, type UnitRow } from "./ledger";
import { withLock } from "./lock";
import { BUSY_STATES, FINAL, parseUnits, readinessOf, type Plan, type Unit } from "./plan";
import { alive } from "./proc";
import { currentWorkers, latestOf, loadState, saveState, storeDir, type RunState, type Start } from "./state";

// 起 worker 的闸门：有没有计划、依赖和文件、并发上限、失败熔断。
// 检查和占位在同一把锁里：协调者会一口气并行起好几个，分开做的话，每个都以为还有名额。

/** 占位最多算这么久。平时进程一退出就不算了，这条只防进程号被别的程序捡去用。 */
const START_TTL_MS = 15 * 60_000;

/** 正在起、还没记进 units.tsv 的。起到一半死掉的不算。 */
export function startingIn(s: RunState): readonly Start[] {
  return (s.starting ?? []).filter((x) => Date.now() - x.at < START_TTL_MS && alive(x.pid));
}

/** 正在起的任务当作在跑来看。 */
export function withStarting(units: readonly Unit[], starting: readonly Start[]): readonly Unit[] {
  return units.map((u) => (starting.some((x) => x.task === u.id && !x.helper) && !BUSY_STATES.includes(u.state) ? { ...u, state: "running" } : u));
}

/** 实现者在哪台。按行里记的地址找，重开之前起的也算：分支还在它那台。 */
function ownerMachine(s: RunState, id: string, row: UnitRow | undefined): string | undefined {
  const workers = s.tasks[id]?.workers ?? [];
  return (workers.find((w) => w.address === row?.terminal) ?? workers.at(-1))?.machine;
}

/** 评审已经结束，只差协调者或用户确认。 */
export function deciding(s: RunState, id: string, state: string): boolean {
  return state === "review" && latestOf(currentWorkers(s.tasks[id])).some((w) => DECIDING.includes(w.recorded?.conclusion ?? ""));
}

/** 任务占着哪几台。在评的连实现者那台也占着：评完要修，还得回那台去。 */
function machinesOf(cfg: Config, s: RunState, id: string, row: UnitRow | undefined): readonly (string | undefined)[] {
  const owner = ownerMachine(s, id, row);
  if (row?.state !== "review") return [owner];
  const reviews = currentWorkers(s.tasks[id]).filter((w) => cfg.roles[w.role] !== undefined && isReview(cfg.roles[w.role]!));
  // 评审结束、等确认的也不让出来：让了就只占文件不占名额，会和别的任务互相等
  return [...new Set([owner, ...latestOf(reviews).map((w) => w.machine)])];
}

export interface Occupied { readonly task: string; readonly state: string; readonly machine?: string; readonly since: number }

/** 从什么时候起占着位置；还没记成在跑的，从过闸门算。 */
const sinceOf = (s: RunState, id: string): number => s.tasks[id]?.since ?? s.starting?.find((x) => x.task === id)?.at ?? 0;

/** 占着名额的任务。数的是任务不是 worker：同一个任务的实现者在等评审时是闲着的，两个人只占一个名额。 */
export function occupied(cfg: Config, s: RunState, units: string): readonly Occupied[] {
  const busy = parseUnits(units).filter((u) => BUSY_STATES.includes(u.state) && !(u.id === FINAL && s.final)) // 整体验证说要修时，要给修它的任务让位
    .flatMap((u) => machinesOf(cfg, s, u.id, unitRow(units, u.id)).map((machine): Occupied => ({ task: u.id, state: deciding(s, u.id, u.state) ? `${u.state}，等确认` : u.state, machine, since: sinceOf(s, u.id) })));
  const fresh = startingIn(s).filter((x) => !x.helper && !busy.some((b) => b.task === x.task && b.machine === x.machine))
    .map((x): Occupied => ({ task: x.task, state: "正在起", machine: x.machine, since: x.at }));
  return [...busy, ...fresh];
}

export const limitOf = (cfg: Config, machine: string | undefined): number => (machine ? cfg.machines[machine]?.max_parallel : undefined) ?? cfg.defaults.max_parallel;

export interface Ask {
  readonly task: string;
  readonly role: string;
  readonly machine?: string;
  readonly review: boolean;
  readonly readOnly: boolean;
  readonly retry: boolean;
  /** 上一个同角色的没交结果就退出了；整体验证的评审者被环境挡住、没评成的也算 */
  readonly died: boolean;
  readonly allowOverlap: boolean;
  /** 起之前看到这个任务有几个同角色的 worker：拿到锁时多了，就是另一个命令刚起过 */
  readonly seen: number;
}

/**
 * 按计划看能不能动手。还没在途的：依赖要到 verified，改同一批文件的都要等。
 * 已经在途的不再查依赖（它的底子后来被退回去改，不该把它卡住），改同一批文件的只等比自己早的。旧账本没记先后，一律按没在途的查。
 */
function planned(plan: Plan, s: RunState, units: readonly Unit[], task: string, allowOverlap: boolean) {
  const inFlight = s.tracked && BUSY_STATES.includes(units.find((u) => u.id === task)?.state ?? "");
  if (!inFlight) return readinessOf(plan, units, task, allowOverlap);
  const free: Plan = { ...plan, tasks: plan.tasks.map((t) => (t.id === task ? { ...t, deps: [] } : t)) };
  return readinessOf(free, units, task, allowOverlap, (other) => sinceOf(s, other) < sinceOf(s, task));
}

/** 计划里的任务，依赖没到 verified、或者有在跑的任务在改同一批文件，就不起。文件这一道只拦会改文件的角色。 */
function checkPlan(run: string, plan: Plan, s: RunState, units: readonly Unit[], a: Ask): void {
  const r = planned(plan, s, units, a.task, a.allowOverlap || a.readOnly);
  if (r?.state !== "waits") return;
  // --allow-overlap 只放行得了文件互斥，放行不了依赖：这句提示只在等文件时给
  const files = planned(plan, s, units, a.task, true)?.state === "ready";
  throw new Exit(r.code, `任务 ${a.task} 现在不能起，${r.why}。orch ready ${run} 看现在能起哪些${files ? "；确认要同时改，带 --allow-overlap" : ""}`);
}

/** 失败到了次数就熔断。返回这次算不算失败后的重派：带了 --retry，或者上一个同角色的 worker 自己报了失败、没交结果就退出了。 */
function checkFailures(run: string, cfg: Config, s: RunState, row: UnitRow | undefined, a: Ask, helper: boolean): boolean {
  if (row?.state === "failed" || row?.state === "abandoned") {
    throw new Exit("TASK_CLOSED", `任务 ${a.task} 已经记成 ${row.state}，不再起 worker。用户明确说要重开，才运行 orch mark ${run} ${a.task} ready（失败次数清零），再来起`);
  }
  // 来帮忙的失败了，不是这个任务失败；还没起过的（包括刚重开的）谈不上重派
  if (helper || !row || !BUSY_STATES.includes(row.state ?? "")) return false;
  const reported = currentWorkers(s.tasks[a.task]).findLast((w) => w.role === a.role)?.recorded?.failed ?? false;
  if (!a.retry && !reported && !a.died) return false;
  const failures = (Number(row.attempts) || 0) + 1;
  if (failures >= cfg.defaults.max_attempts) {
    throw new Exit("ATTEMPT_LIMIT", `任务 ${a.task} 已经失败 ${failures} 次，到了 max_attempts，不再重派。运行 orch mark ${run} ${a.task} failed，告诉用户原因，绕开它重新规划其余任务`);
  }
  return true;
}

/** 这台排在 task 前面的。它自己不占着这台，就都排在前面。 */
function ahead(all: readonly Occupied[], task: string, machine: string | undefined): readonly Occupied[] {
  const here = all.filter((o) => o.machine === machine);
  const mine = here.find((o) => o.task === task);
  return mine ? here.filter((o) => o.since < mine.since) : here;
}

/**
 * 名额满了就不起新的。已经占着的任务（起评审、换人修）照常放行，不然满了以后谁也走不到 verified；
 * 只有验过又退回来的，要等比它早的。来评审的还要占实现者那台，两台都得有空。
 */
function checkCapacity(cfg: Config, all: readonly Occupied[], a: Ask, machines: readonly (string | undefined)[]): void {
  for (const machine of machines) {
    const before = ahead(all, a.task, machine);
    const limit = limitOf(cfg, machine);
    if (before.length < limit) continue;
    throw new Exit("NO_SLOT", `${machine ?? "本机"}已经有 ${before.length} 个任务在途，到了 max_parallel（${limit}），任务 ${a.task} 先不起。占着的：${before.map((o) => `${o.task}（${o.state}）`).join("、")}。等有任务到 verified 再起${all.some((o) => o.task === a.task && o.machine !== machine) ? "；去掉 --on，起在它原来那台就不用等" : ""}`);
  }
}

/** 过闸门，过了就占上位置，直到 recordSpawn 把它记成在跑。旧账本的状态是手工记的，只查计划，不数名额也不占位。 */
export function admit(repo: string, run: string, cfg: Config, a: Ask): { readonly retry: boolean; readonly fresh: boolean } {
  const dir = storeDir(repo, run);
  return withLock(dir, () => {
    const s = loadState(repo, run);
    if (s.planned === false) throw new Exit("NO_PLAN", `编排 ${run} 还没有计划：把任务写进 ${dir}/plan.toml（格式见 references/store.md），运行 orch plan ${run}，再来起 worker`);
    const plan = s.planned ? loadPlan(repo, run) : undefined;
    const units = unitsText(repo, run);
    const starting = startingIn(s);
    if (!s.tracked) {
      if (plan) checkPlan(run, plan, s, parseUnits(units), a);
      return { retry: false, fresh: false };
    }
    const row = unitRow(units, a.task);
    const helper = row !== undefined && a.readOnly && !a.review && row.role !== a.role;
    const twice = starting.some((x) => x.task === a.task && x.role === a.role) || (s.tasks[a.task]?.workers.filter((w) => w.role === a.role).length ?? 0) !== a.seen;
    if (twice) throw new Exit("ALREADY_STARTED", `另一个 orch 命令刚给任务 ${a.task} 起了 ${a.role}，这次不起。orch ready ${run} 看现在的状态`);
    const retry = checkFailures(run, cfg, s, row, a, helper);
    if (plan) checkPlan(run, plan, s, withStarting(parseUnits(units), starting), a);
    const all = occupied(cfg, s, units);
    const machines = a.review && row ? [...new Set([a.machine, ownerMachine(s, a.task, row)])] : [a.machine];
    checkCapacity(cfg, all, a, machines);
    const mine = machines.map((machine): Start => ({ task: a.task, role: a.role, ...(machine ? { machine } : {}), ...(helper ? { helper } : {}), pid: process.pid, at: Date.now() }));
    saveState({ ...s, starting: [...starting, ...mine] });
    return { retry, fresh: !helper && !all.some((o) => o.task === a.task) };
  });
}

/** 任务变成要修以后，现在动手会撞上什么。已经验过又退回来的，名额和文件可能都给了别人；状态得照实记，所以只提醒。 */
export function fixingConflicts(repo: string, run: string, cfg: Config, task: string, allowOverlap = false): readonly Failure[] {
  const s = loadState(repo, run);
  const units = unitsText(repo, run);
  const plan = s.planned ? loadPlan(repo, run) : undefined;
  const table = withStarting(parseUnits(units), startingIn(s));
  const files = plan ? planned(plan, s, table, task, allowOverlap) : undefined;
  const all = occupied(cfg, s, units);
  const over = [...new Set(all.filter((o) => o.task === task).map((o) => o.machine))].flatMap((machine): readonly Failure[] => {
    const before = ahead(all, task, machine);
    return before.length >= limitOf(cfg, machine) ? [{ code: "NO_SLOT", message: `先别发修复：${machine ?? "本机"}的名额给了 ${before.map((o) => o.task).join("、")}，到了 max_parallel（${limitOf(cfg, machine)}），等其中一个到 verified` }] : [];
  });
  return [...(files?.state === "waits" ? [{ code: files.code, message: `先别发修复：${files.why}` }] : []), ...over];
}
