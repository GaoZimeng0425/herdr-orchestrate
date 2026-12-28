import { Exit } from "./errors";
import { fill } from "./naming";
import { RUN_MODES, type RunMode } from "./mode";

export type Landing = "stack" | "full";
/** task：直接用改这个任务的人（实现者、fixer）的目录，依赖和编译缓存都在；用不了时退回 detached */
export type WorktreeMode = "branch" | "task" | "detached" | "none";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

interface Dials {
  readonly model?: string;
  readonly effort?: Effort;
}

/** 命令行给的 effort 档位：不是五个之一就报错。 */
export function parseEffort(value: string): Effort {
  if (!EFFORTS.includes(value as Effort)) throw new Exit("BAD_ARGS", `effort 只能是 ${EFFORTS.join(" / ")}，现在是 ${JSON.stringify(value)}`);
  return value as Effort;
}

export interface Defaults extends Dials {
  readonly max_parallel: number;
  readonly max_attempts: number;
  /** 同一个任务最多评审几轮；到了就不再派修复，改成逐条裁定（见 references/failure.md 的修复循环） */
  readonly max_review_rounds: number;
  /** 整体验证里一条命令最多跑几分钟，到点停掉 */
  readonly verify_minutes: number;
  readonly landing: Landing;
  /** 自动合并前面任务的代码时用的提交说明。仓库的提交钩子有格式要求的，改它 */
  readonly merge_message: string;
  readonly worktree_dir: string;
  readonly branch: string;
  readonly command: string;
  /** 不写时由协调者在定框时问用户 */
  readonly mode?: RunMode;
}

export interface Role extends Dials {
  readonly rules: string;
  readonly skills: readonly string[];
  readonly optional_skills: readonly string[];
  readonly command?: string;
  readonly worktree: WorktreeMode;
  /** 只读角色：orch 记下它起跑时目录的样子，orch result 时比对，有改动就退出码 4 */
  readonly read_only: boolean;
  /** 结果文件怎么校验：review = 评审结果，起它必须带 --sha 和 --task-brief，orch result 逐条核对验收点 */
  readonly result?: "review";
}

/** 另一台经 hc 连着的机器：worker 可以起在那台上，结果仍写回本机的账本。 */
export interface Machine {
  readonly repo: string;
  readonly space: string;
  readonly coordinator: string;
  readonly max_parallel: number;
  readonly shell: string;
}

/**
 * 项目 .orch.toml 想换的一条启动命令。它会在用户机器上执行，所以要用户看过、同意了才用。
 * 两条都是占位符填好以后的样子：只看模板的话，项目换个 model 就能换掉真正执行的东西。
 */
export interface CommandAsk {
  readonly role: string;
  readonly command: string;
  /** 不同意时用的：用户自己的那条 */
  readonly yours: string;
}

/** 项目 .orch.toml 想要、但只有用户能定的。读配置时不生效，由 orch init 带回用户的答复，见 asks.ts。 */
export interface Asks {
  readonly mode?: RunMode;
  readonly commands: readonly CommandAsk[];
}

export interface Config {
  readonly asks: Asks;
  /** 项目写的启动命令，原文：表名（defaults 或角色名）→ 命令。用户同意了才由 withProjectCommands 换上 */
  readonly projectCommands: Readonly<Record<string, string>>;
  readonly defaults: Defaults;
  readonly roles: Readonly<Record<string, Role>>;
  readonly machines: Readonly<Record<string, Machine>>;
  readonly coordinator: { readonly skills: readonly string[]; readonly optional_skills: readonly string[] };
}

type Table = Record<string, unknown>;

const DEFAULT_VERIFY_MINUTES = 30;
const DEFAULT_MERGE_MESSAGE = "接上 {task}";
const DEFAULT_KEYS = ["max_parallel", "max_attempts", "max_review_rounds", "verify_minutes", "merge_message", "landing", "worktree_dir", "branch", "command", "model", "effort", "mode"];
const ROLE_KEYS = ["rules", "skills", "optional_skills", "command", "worktree", "model", "effort", "read_only", "result"];
const COORDINATOR_KEYS = ["skills", "optional_skills"];
const MACHINE_KEYS = ["repo", "space", "coordinator", "max_parallel", "shell"];
// worker 经这个 shell 的 -lic 启动，才能拿到那台 .zshrc 里的 PATH（claude、bun 全局命令）
const DEFAULT_MACHINE_SHELL = "/bin/zsh";

function asTable(value: unknown, where: string): Table {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Exit("BAD_CONFIG", `配置错误：[${where}] 必须是一个表`);
  }
  return value as Table;
}

function checkKeys(table: Table, allowed: readonly string[], where: string): void {
  const unknown = Object.keys(table).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw new Exit("BAD_CONFIG", `配置错误：未知的键 ${unknown.map((k) => `${where}.${k}`).join(", ")}（允许：${allowed.join(", ")}）`);
  }
}

function mergeSections(base: Table, over: Table): Table {
  const names = [...new Set([...Object.keys(base), ...Object.keys(over)])];
  return Object.fromEntries(
    names.map((name) => [name, { ...asTable(base[name] ?? {}, name), ...asTable(over[name] ?? {}, name) }]),
  );
}

function str(table: Table, key: string, where: string): string {
  const v = table[key];
  if (typeof v !== "string" || v.length === 0) throw new Exit("BAD_CONFIG", `配置错误：${where}.${key} 必须是非空字符串`);
  return v;
}

function int(table: Table, key: string, where: string): number {
  const v = table[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new Exit("BAD_CONFIG", `配置错误：${where}.${key} 必须是正整数`);
  return v;
}

function bool(table: Table, key: string, where: string): boolean {
  const v = table[key];
  if (typeof v !== "boolean") throw new Exit("BAD_CONFIG", `配置错误：${where}.${key} 只能是 true / false，现在是 ${JSON.stringify(v)}`);
  return v;
}

function strList(table: Table, key: string, where: string): readonly string[] {
  const v = table[key] ?? [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new Exit("BAD_CONFIG", `配置错误：${where}.${key} 必须是字符串列表`);
  }
  return v as string[];
}

function oneOf<T extends string>(table: Table, key: string, where: string, allowed: readonly T[]): T {
  const v = table[key];
  if (!allowed.includes(v as T)) throw new Exit("BAD_CONFIG", `配置错误：${where}.${key} 只能是 ${allowed.join(" / ")}，现在是 ${JSON.stringify(v)}`);
  return v as T;
}

function parseDials(t: Table, where: string): Dials {
  return {
    model: t.model === undefined ? undefined : str(t, "model", where),
    effort: t.effort === undefined ? undefined : oneOf(t, "effort", where, EFFORTS),
  };
}

/** 占位符写错了在这里就报：留到合并时才发现，任务已经做了一半。 */
function mergeMessage(t: Table): string {
  const v = str(t, "merge_message", "defaults");
  try {
    fill(v, { task: "", run: "" });
  } catch (e) {
    throw new Exit("BAD_CONFIG", `配置错误：defaults.merge_message：${e instanceof Error ? e.message : String(e)}（只能用 {task} {run}）`);
  }
  return v;
}

function parseDefaults(t: Table): Defaults {
  checkKeys(t, DEFAULT_KEYS, "defaults");
  return {
    max_parallel: int(t, "max_parallel", "defaults"),
    max_attempts: int(t, "max_attempts", "defaults"),
    max_review_rounds: int(t, "max_review_rounds", "defaults"),
    verify_minutes: t.verify_minutes === undefined ? DEFAULT_VERIFY_MINUTES : int(t, "verify_minutes", "defaults"),
    merge_message: t.merge_message === undefined ? DEFAULT_MERGE_MESSAGE : mergeMessage(t),
    landing: oneOf(t, "landing", "defaults", ["stack", "full"] as const),
    worktree_dir: str(t, "worktree_dir", "defaults"),
    branch: str(t, "branch", "defaults"),
    command: str(t, "command", "defaults"),
    mode: t.mode === undefined ? undefined : oneOf(t, "mode", "defaults", RUN_MODES),
    ...parseDials(t, "defaults"),
  };
}

function parseRole(t: Table, name: string): Role {
  checkKeys(t, ROLE_KEYS, name);
  return {
    rules: str(t, "rules", name),
    skills: strList(t, "skills", name),
    optional_skills: strList(t, "optional_skills", name),
    command: t.command === undefined ? undefined : str(t, "command", name),
    worktree: t.worktree === undefined ? "branch" : oneOf(t, "worktree", name, ["branch", "task", "detached", "none"] as const),
    read_only: t.read_only === undefined ? false : bool(t, "read_only", name),
    result: t.result === undefined ? undefined : oneOf(t, "result", name, ["review"] as const),
    ...parseDials(t, name),
  };
}

function parseMachine(t: Table, name: string, fallbackParallel: number): Machine {
  const where = `machines.${name}`;
  checkKeys(t, MACHINE_KEYS, where);
  return {
    repo: str(t, "repo", where),
    space: str(t, "space", where),
    coordinator: str(t, "coordinator", where),
    max_parallel: t.max_parallel === undefined ? fallbackParallel : int(t, "max_parallel", where),
    shell: t.shell === undefined ? DEFAULT_MACHINE_SHELL : str(t, "shell", where),
  };
}

/** 项目 .orch.toml 跟着代码走，别人克隆下来就带着它：自动合并不能由它打开。 */
function checkProjectLanding(project: Table): void {
  const { landing } = asTable(project.defaults ?? {}, "defaults");
  if (landing !== undefined && landing !== "stack") {
    throw new Exit("BAD_CONFIG", '配置错误：项目 .orch.toml 的 defaults.landing 只能是 "stack"。「full」是评审通过后由协调者合并，只能由用户自己定：写进全局 roles.toml 的 [defaults]，或 auto 级别下用户授权后记进 standing.md');
  }
}

/** 有 command 的表：[defaults] 和各个角色。 */
const launches = (table: string): boolean => table !== "machines" && table !== "coordinator";

/** 项目写的级别和启动命令拿出来单放，剩下的照常合并。 */
function withoutAsks(project: Table): Table {
  return Object.fromEntries(Object.entries(project).map(([name, value]) => {
    if (!launches(name)) return [name, value];
    const { command: _, ...rest } = asTable(value, name);
    const { mode: __, ...others } = rest;
    return [name, name === "defaults" ? others : rest];
  }));
}

const commandsIn = (project: Table): Readonly<Record<string, string>> => Object.fromEntries(Object.keys(project).filter(launches).flatMap((name) => {
  const t = asTable(project[name], name);
  return t.command === undefined ? [] : [[name, str(t, "command", name)]];
}));

/** 项目建议的级别。和用户自己的一样就不算：照不照它都一个结果，不用问。 */
function modeAsk(project: Table, mine: RunMode | undefined): { readonly mode?: RunMode } {
  const wanted = asTable(project.defaults ?? {}, "defaults");
  if (wanted.mode === undefined) return {};
  const mode = oneOf(wanted, "mode", "defaults", RUN_MODES);
  return mode === mine ? {} : { mode };
}

/** 换上项目的启动命令以后，哪些角色起出来的不一样。 */
function commandAsks(cfg: Config): readonly CommandAsk[] {
  if (Object.keys(cfg.projectCommands).length === 0) return [];
  const theirs = withProjectCommands(cfg);
  return Object.keys(cfg.roles)
    .map((role) => ({ role, command: resolveRole(theirs, role).command, yours: resolveRole(cfg, role).command }))
    .filter((a) => a.command !== a.yours);
}

/** 用户同意了用项目的启动命令。 */
export function withProjectCommands(cfg: Config): Config {
  const theirs = cfg.projectCommands;
  return {
    ...cfg,
    defaults: { ...cfg.defaults, command: theirs.defaults ?? cfg.defaults.command },
    roles: Object.fromEntries(Object.entries(cfg.roles).map(([name, r]) => [name, { ...r, command: theirs[name] ?? r.command }])),
  };
}

export function parseConfig(globalText: string, projectText: string | null): Config {
  const project = projectText ? (Bun.TOML.parse(projectText) as Table) : {};
  const global = Bun.TOML.parse(globalText) as Table;
  checkProjectLanding(project);
  const merged = mergeSections(global, withoutAsks(project));
  const { defaults = {}, coordinator = {}, machines = {}, ...roleTables } = merged;
  const coord = asTable(coordinator, "coordinator");
  checkKeys(coord, COORDINATOR_KEYS, "coordinator");
  const parsedDefaults = parseDefaults(asTable(defaults, "defaults"));
  const cfg: Config = {
    asks: { ...modeAsk(project, parsedDefaults.mode), commands: [] },
    projectCommands: commandsIn(project),
    defaults: parsedDefaults,
    machines: Object.fromEntries(Object.entries(asTable(machines, "machines"))
      .map(([name, t]) => [name, parseMachine(asTable(t, `machines.${name}`), name, parsedDefaults.max_parallel)])),
    roles: Object.fromEntries(Object.entries(roleTables).map(([name, t]) => [name, parseRole(asTable(t, name), name)])),
    coordinator: { skills: strList(coord, "skills", "coordinator"), optional_skills: strList(coord, "optional_skills", "coordinator") },
  };
  return { ...cfg, asks: { ...cfg.asks, commands: commandAsks(cfg) } };
}

// 值会经 zsh -lic 执行，所以带上单引号：sonnet[1m] 不加引号会被当成通配符
function quoted(v: string | undefined): string | undefined {
  return v === undefined ? undefined : `'${v.replaceAll("'", "'\\''")}'`;
}

export function requireMachine(cfg: Config, name: string): Machine {
  const m = cfg.machines[name];
  if (!m) {
    const known = Object.keys(cfg.machines);
    throw new Exit("UNKNOWN_MACHINE", `未配置的机器 ${name}（已配置：${known.length > 0 ? known.join(", ") : "无，见 roles.toml 文件头的 [machines.<名>]"}）`);
  }
  return m;
}

/**
 * 一个角色在某次派发里实际的样子：model、effort 定了，command 里的占位符也就换好了。
 * dials 是这一次的覆盖（orch spawn --model / --effort），只影响这一个 worker，不改配置文件。
 */
export function resolveRole(cfg: Config, name: string, dials: Dials = {}): Role & { readonly command: string } {
  const role = cfg.roles[name];
  if (!role) throw new Exit("UNKNOWN_ROLE", `未知角色 ${name}（已配置：${Object.keys(cfg.roles).join(", ")}）`);
  const model = dials.model ?? role.model ?? cfg.defaults.model;
  const effort = dials.effort ?? role.effort ?? cfg.defaults.effort;
  return { ...role, model, effort, command: fill(role.command ?? cfg.defaults.command, { model: quoted(model), effort: quoted(effort) }) };
}

export function resolveSkills(
  names: readonly string[],
  repo: string,
  home: string,
  exists: (path: string) => boolean,
): { readonly paths: readonly string[]; readonly missing: readonly string[] } {
  const found = names.map((n) => [`${repo}/.claude/skills/${n}/SKILL.md`, `${home}/.claude/skills/${n}/SKILL.md`].find(exists));
  return {
    paths: found.filter((p): p is string => p !== undefined),
    missing: names.filter((_, i) => found[i] === undefined),
  };
}
