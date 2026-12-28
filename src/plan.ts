// 结构化计划（.orch/<run>/plan.toml）：协调者在定框时写，orch 校验它、由它生成任务清单、起 worker 时按它拦。
// 校验把所有问题一次报全，协调者一次改完；调度只看 units.tsv 的 state 和计划里的依赖、文件。
import type { Role } from "./config";
import type { Code } from "./errors";

type Table = Record<string, unknown>;

export interface PlanTask {
  readonly id: string;
  readonly title: string;
  readonly role: string;
  readonly deps: readonly string[];
  /** 能改的路径：相对仓库根，目录以 / 结尾，支持 * 和 ** */
  readonly files: readonly string[];
  /** 证明这个任务成了的命令 */
  readonly verify: string;
}

/** 整体验收标准：没有任务认领的一条，没有人会查 */
export interface PlanGoal {
  readonly id: string;
  readonly text: string;
  readonly tasks: readonly string[];
}

/** 整体验证用的任务名，见 cmd-verify.ts。计划里的任务不能叫这个。 */
export const FINAL = "final";

export interface Plan {
  readonly goal: string;
  /** 整体验证时，在合好的目录里先跑的命令（比如装依赖）；没有就是空 */
  readonly setup: string;
  /** 整体验证时只跑这一条，代替逐个跑每个任务的 verify；没有就是空 */
  readonly verify: string;
  readonly acceptance: readonly PlanGoal[];
  readonly tasks: readonly PlanTask[];
  /** 会改文件的任务（角色不是 read_only）：文件互斥只管它们 */
  readonly writers: ReadonlySet<string>;
}

export type ParsedPlan = { readonly plan: Plan } | { readonly problems: readonly string[] };

const TOP_KEYS = ["goal", "setup", "verify", "acceptance", "tasks"];
// 任务级的验收点不在这里：它们写在任务 brief 的 ACCEPTANCE 栏，起评审时 orch 从那里切出来逐条核对（见 brief.ts）
const TASK_KEYS = ["id", "title", "role", "deps", "files", "verify"];
const GOAL_KEYS = ["id", "text", "tasks"];
// id 会进分支名、worktree 目录名和结果文件名，所以只放行这些字符
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ID_MAX = 48;

function asTable(value: unknown): Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Table) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function list(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string").map((x) => x.trim()) : [];
}

function badList(value: unknown): boolean {
  return value !== undefined && (!Array.isArray(value) || value.some((x) => typeof x !== "string"));
}

/** 一个能改的路径：相对仓库根，不用反斜杠，不往上走。 */
function pathProblem(path: string): string | undefined {
  if (path === "") return "是空的";
  if (path.startsWith("/")) return `${path} 以 / 开头，要写相对仓库根的路径`;
  if (path.includes("\\")) return `${path} 用了反斜杠，统一用 /`;
  if (path.split("/").includes("..")) return `${path} 里有 ..`;
  return undefined;
}

/** 依赖成环时返回环上的路径，不成环返回空。任务数不多，递归够用。 */
function findCycle(tasks: readonly PlanTask[]): string[] | undefined {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): string[] | undefined => {
    if (done.has(id)) return undefined;
    const at = path.indexOf(id);
    if (at >= 0) return [...path.slice(at), id];
    path.push(id);
    for (const dep of byId.get(id)?.deps ?? []) {
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    path.pop();
    done.add(id);
    return undefined;
  };
  for (const t of tasks) {
    const cycle = visit(t.id);
    if (cycle) return cycle;
  }
  return undefined;
}

/**
 * 读 plan.toml。roles 是 roles.toml 里的角色表：角色不在里面、或者一个实现类任务缺了必填项，都算问题。
 * 有问题时返回全部问题，没有问题时返回计划。
 */
export function parsePlan(toml: string, roles: Readonly<Record<string, Pick<Role, "read_only">>>): ParsedPlan {
  let root: Table;
  try {
    root = asTable(Bun.TOML.parse(toml));
  } catch (e) {
    return { problems: [`不是合法的 TOML：${e instanceof Error ? e.message : String(e)}`] };
  }
  const problems: string[] = [];
  const unknownTop = Object.keys(root).filter((k) => !TOP_KEYS.includes(k));
  if (unknownTop.length > 0) problems.push(`多出了不认识的键：${unknownTop.join("、")}（只能有 goal、setup、verify、[[acceptance]]、[[tasks]]）`);

  const goal = text(root.goal);
  if (!goal) problems.push("goal：写一句话的完成条件，要能数，比如「5 个任务全部 verified，按 stack 交付」");

  for (const key of ["setup", "verify"] as const) {
    if (root[key] !== undefined && !text(root[key])) problems.push(`${key}：要写成一条命令，不需要就不写`);
  }

  const rawTasks = Array.isArray(root.tasks) ? root.tasks : [];
  if (rawTasks.length === 0) problems.push("[[tasks]]：一个任务都没有");
  const tasks: PlanTask[] = [];
  const seen = new Set<string>();
  rawTasks.forEach((raw, i) => {
    const t = asTable(raw);
    const id = text(t.id);
    const at = `tasks[${i}]${id ? `（${id}）` : ""}`;
    const unknown = Object.keys(t).filter((k) => !TASK_KEYS.includes(k));
    if (unknown.length > 0) problems.push(`${at}：多出了不认识的键 ${unknown.join("、")}（只能有 ${TASK_KEYS.join("、")}）`);
    if (unknown.includes("acceptance")) problems.push(`${at}：验收点不写在计划里，写在这个任务的 brief 的 ACCEPTANCE 栏（见 references/brief.md）`);
    if (!ID_RE.test(id) || id.includes("..") || id.endsWith(".lock") || id.length > ID_MAX) {
      problems.push(`${at}：id 是 ${JSON.stringify(id)}，只能用字母、数字、. _ -，不以 . 开头，不含 ..，不超过 ${ID_MAX} 个字符`);
    } else if (seen.has(id)) {
      problems.push(`${at}：id 和前面的任务重复`);
      return;
    }
    seen.add(id);
    const title = text(t.title);
    if (!title) problems.push(`${at}：没有 title`);
    const role = text(t.role);
    const known = role in roles;
    if (!known) problems.push(`${at}：role "${role}" 不在 roles.toml 里（有：${Object.keys(roles).join(", ")}）`);
    for (const key of ["deps", "files"] as const) {
      if (badList(t[key])) problems.push(`${at}：${key} 要写成字符串列表`);
    }
    const task: PlanTask = { id, title: title.replace(/\s+/g, " "), role, deps: list(t.deps), files: list(t.files), verify: text(t.verify) };
    tasks.push(task);
    // 调研这类只读角色不改文件，路径和验证都可以不写；会改文件的必须写全，写不出来说明这件活还没想清楚
    if (known && !roles[role]!.read_only) {
      if (task.files.length === 0) problems.push(`${at}：files 是空的。会改文件的任务要写能改的路径`);
      if (!task.verify) problems.push(`${at}：没有 verify。写一条能证明这个任务成了的命令`);
    }
    for (const p of task.files) {
      const bad = pathProblem(p);
      if (bad) problems.push(`${at}：files 里的 ${bad}`);
    }
  });

  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) {
    for (const dep of t.deps) {
      if (dep === t.id) problems.push(`任务 ${t.id} 依赖它自己`);
      else if (!byId.has(dep)) problems.push(`任务 ${t.id} 依赖 ${dep}，计划里没有这个任务`);
    }
  }
  // 自己依赖自己的上面已经报过，这里只报两个以上任务绕成的环
  const cycle = findCycle(tasks);
  if (cycle && cycle.length > 2) problems.push(`依赖成环：${cycle.join(" → ")}`);

  const goals: PlanGoal[] = [];
  const goalIds = new Set<string>();
  const rawGoals = Array.isArray(root.acceptance) ? root.acceptance : [];
  rawGoals.forEach((raw, i) => {
    const g = asTable(raw);
    const id = text(g.id);
    const at = `acceptance[${i}]${id ? `（${id}）` : ""}`;
    const unknown = Object.keys(g).filter((k) => !GOAL_KEYS.includes(k));
    if (unknown.length > 0) problems.push(`${at}：多出了不认识的键 ${unknown.join("、")}（只能有 id、text、tasks）`);
    if (!id) {
      problems.push(`${at}：没有 id`);
      return;
    }
    if (goalIds.has(id)) {
      problems.push(`${at}：id 和前面的重复`);
      return;
    }
    goalIds.add(id);
    if (badList(g.tasks)) problems.push(`${at}：tasks 要写成字符串列表`);
    const owners = list(g.tasks);
    const goal: PlanGoal = { id, text: text(g.text), tasks: owners };
    goals.push(goal);
    if (!goal.text) problems.push(`${at}：没有 text`);
    if (owners.length === 0) problems.push(`${at}：tasks 是空的。写这条标准落在哪个任务上，不写就没有人会查它`);
    for (const owner of owners) if (!byId.has(owner)) problems.push(`${at}：认领的任务 ${owner} 不在计划里`);
  });

  if (problems.length > 0) return { problems };
  const writers = new Set(tasks.filter((t) => !roles[t.role]!.read_only).map((t) => t.id));
  return { plan: { goal, setup: text(root.setup), verify: text(root.verify), acceptance: goals, tasks, writers } };
}

/** 路径键：不分大小写，去掉开头的 ./，反斜杠当斜杠，去掉结尾的 /。带通配符的只算第一个通配符前面的目录，它罩住下面的全部。 */
export function pathKey(path: string): string {
  const plain = path.trim().replace(/\\/g, "/").replace(/^(\.?\/)+/, "").replace(/\/{2,}/g, "/").toLowerCase();
  const wildcard = plain.search(/[*?]/);
  const key = wildcard === -1 ? plain : plain.slice(0, plain.lastIndexOf("/", wildcard) + 1);
  return key.replace(/\/+$/, "");
}

/** 同一个文件，或者一个在另一个的目录下面。 */
export function overlaps(a: string, b: string): boolean {
  if (a === "" || b === "" || a === b) return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function sharedPaths(a: PlanTask, b: PlanTask): string[] {
  return a.files.filter((p) => b.files.some((q) => overlaps(pathKey(p), pathKey(q))));
}

/** a 沿着依赖能不能走到 b */
function reaches(a: PlanTask, byId: ReadonlyMap<string, PlanTask>, b: string): boolean {
  return a.deps.some((d) => d === b || (byId.has(d) ? reaches(byId.get(d)!, byId, b) : false));
}

/** 没有依赖关系、又改同一批文件的实现类任务：它们会一前一后跑，后起的接在先做完的代码上（见 base.ts），合并时不会撞。 */
export function overlapsIn(plan: Plan): { readonly a: string; readonly b: string; readonly paths: readonly string[] }[] {
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const writers = plan.tasks.filter((t) => plan.writers.has(t.id));
  const out: { a: string; b: string; paths: string[] }[] = [];
  for (const [i, a] of writers.entries()) {
    for (const b of writers.slice(i + 1)) {
      if (reaches(a, byId, b.id) || reaches(b, byId, a.id)) continue;
      const paths = sharedPaths(a, b);
      if (paths.length > 0) out.push({ a: a.id, b: b.id, paths });
    }
  }
  return out;
}

// ---- 任务清单 units.tsv ----

export const UNITS_HEADER = "id\ttitle\trole\tdeps\tstate\tbranch\tworktree\tterminal\tattempts\tbrief";
/** 依赖到了才算完成的状态 */
export const DONE_STATES = ["verified", "landed"];
/** 还占着文件的状态：在改、在评、在修 */
export const BUSY_STATES = ["running", "review", "fixing"];

export interface Unit {
  readonly id: string;
  readonly title: string;
  readonly role: string;
  /** 多个依赖用逗号分开 */
  readonly deps: readonly string[];
  readonly state: string;
}

/** 第一行是表头。id 为空的行不看。 */
export function parseUnits(text: string): Unit[] {
  return text.split("\n").slice(1).filter((line) => line.trim() !== "").map((line) => {
    const [id = "", title = "", role = "", deps = "", state = ""] = line.split("\t");
    return { id: id.trim(), title, role, deps: deps.split(",").map((d) => d.trim()).filter(Boolean), state: state.trim() };
  }).filter((u) => u.id !== "");
}

/** 制表符和换行会撑破一行，换成空格。 */
export const cell = (value: string): string => value.replace(/[\t\r\n]+/g, " ");

/** orch plan 往 units.tsv 追加的新行：没有依赖的可以直接起（ready），有依赖的等（pending）。其余几列留给协调者。 */
export function unitsLine(t: PlanTask): string {
  return [t.id, t.title, t.role, t.deps.join(","), t.deps.length === 0 ? "ready" : "pending", "", "", "", "0", ""].map(cell).join("\t");
}

/** 一个任务现在能不能起。和 ready.ts 的 Readiness（终端就绪了没有）不是一回事。 */
export type TaskReadiness = { readonly state: "ready" } | { readonly state: "waits"; readonly code: Code; readonly why: string };

/** 一个任务现在能不能起。不在计划里的任务返回空：不检查。waitsFor：改同一批文件的，要不要等它；不写就都等。 */
export function readinessOf(plan: Plan, units: readonly Unit[], id: string, allowOverlap: boolean, waitsFor: (other: string) => boolean = () => true): TaskReadiness | undefined {
  const task = plan.tasks.find((t) => t.id === id);
  if (!task) return undefined;
  const stateOf = (dep: string) => units.find((u) => u.id === dep)?.state;
  const waiting = task.deps.filter((dep) => !DONE_STATES.includes(stateOf(dep) ?? ""));
  if (waiting.length > 0) {
    return { state: "waits", code: "DEPS_NOT_READY", why: `等 ${waiting.map((dep) => `${dep}（${stateOf(dep) ? `现在 ${stateOf(dep)}` : "不在 units.tsv 里，重跑 orch plan"}）`).join("、")}到 verified` };
  }
  if (plan.writers.has(id) && !allowOverlap) {
    const busy = units.filter((u) => u.id !== id && BUSY_STATES.includes(u.state) && plan.writers.has(u.id) && waitsFor(u.id));
    for (const other of busy) {
      const paths = sharedPaths(task, plan.tasks.find((t) => t.id === other.id)!);
      if (paths.length > 0) return { state: "waits", code: "FILES_BUSY", why: `等 ${other.id} 到 verified：都改 ${paths.join("、")}` };
    }
  }
  return { state: "ready" };
}
