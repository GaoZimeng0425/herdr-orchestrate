import { basename, resolve } from "node:path";
import { isAncestor, mainLine, reviewed, type Part } from "./base";
import { acceptanceItems } from "./brief";
import type { Config } from "./config";
import { fullShaAt } from "./context";
import { alive } from "./gate";
import { lastVerdict } from "./ledger";
import { fill } from "./naming";
import { DONE_STATES, FINAL, type Plan, type PlanTask, type Unit } from "./plan";
import { runAt, type Place } from "./remote";
import { contentAt, diffSnapshots, snapshotAt } from "./snapshot";
import { currentWorkers, type FinalState, type RunState, type Worker } from "./state";
import { run as sh } from "./sys";

// 整体验证的判断：要合哪些、目录还是不是合出来的样子、验过的还算不算数。只看不改；动手的在 cmd-verify.ts。

const PASSED: readonly string[] = ["pass", "accepted"];

/** 分支名和目录名里的任务名。目录模板默认不带编排名，几个编排的整体验证会撞在一起，所以补上。 */
export function finalPlaces(cfg: Config, repo: string, run: string): { readonly branch: string; readonly worktree: string } {
  const vars = { repo: basename(repo), run, role: FINAL };
  return { branch: fill(cfg.defaults.branch, { ...vars, task: FINAL }), worktree: resolve(repo, fill(cfg.defaults.worktree_dir, { ...vars, task: finalDirTask(cfg, run) })) };
}
export const finalDirTask = (cfg: Config, run: string): string => (cfg.defaults.worktree_dir.includes("{run}") ? FINAL : `${FINAL}-${run}`);

export interface Whole {
  readonly parts: readonly Part[];
  /** 要告诉协调者和评审者的：哪些 landed 的不在本地主线里，或者看不出在不在 */
  readonly notes: readonly string[];
}

type There = "yes" | "no" | "unclear";

/**
 * 记成 landed 的，代码在不在当前主线里。squash 合并的提交号对不上，就从新到旧看分叉以后的主线提交：
 * 在哪个上面再合一次都不多出东西，那时就已经合进来了；后来又被改掉、删掉的不算没合。
 */
function carried(place: Place, sha: string): There {
  if (isAncestor(place, sha, "HEAD")) return "yes";
  const git = (...args: string[]) => runAt(place, ["git", "-C", place.repo, ...args]);
  const since = git("log", "--first-parent", "--format=%H %T", `${sha}..HEAD`).out.split("\n").filter(Boolean).map((l) => l.split(" "));
  if (since.some(([commit, tree]) => { const m = git("merge-tree", "--write-tree", commit!, sha); return m.code === 0 && m.out === tree; })) return "yes";
  // 合不拢的不硬合：合进去时改过几行的 squash 也会这样，硬合就再也验不过了
  return git("merge-tree", "--write-tree", "HEAD", sha).code === 0 ? "no" : "unclear";
}

/** 整个编排做出来的：当前主线，加上还没合并的每个任务。 */
export function wholeOf(place: Place, plan: Plan, units: readonly Unit[], ledger: string): Whole {
  const mine = units.filter((u) => plan.writers.has(u.id));
  const alone = mine.filter((u) => u.state === "landed").map((u): { name: string; sha: string | undefined; there: There } => {
    const row = lastVerdict(ledger, u.id);
    const sha = row?.head_sha ? fullShaAt(place, row.head_sha) : undefined;
    return { name: u.id, sha, there: sha ? carried(place, sha) : "unclear" };
  });
  // 后面的任务接在它上面、已经在主线里了，它就也在：它的东西被后面的改掉了不算没合
  const landed = alone.map((x) => (x.sha && alone.some((y) => y !== x && y.there === "yes" && y.sha && isAncestor(place, x.sha!, y.sha)) ? { ...x, there: "yes" as const } : x));
  return {
    parts: [mainLine(place), ...landed.filter((x) => x.there === "no").map(({ name, sha }) => ({ name, sha })), ...reviewed(place, mine, ledger)],
    notes: landed.filter((x) => x.there !== "yes").map((x) => (x.there === "no"
      ? `${x.name} 记成 landed，但本地主线里没有它的代码（多半是还没 git pull），这次照它评审过的提交合进来了`
      : `${x.name} 记成 landed，看不出它的代码在不在本地主线里（没 git pull，或者合并以后又改过），没有另外合进来，自己核对一下`)),
  };
}

/** 主线上有、哪个任务的分支里都没有的：修复任务的分支里也不会有，要写明先合进来。 */
export function mainApart(place: Place, parts: readonly Part[]): string | undefined {
  const [main, ...rest] = parts;
  return main?.sha && !rest.some((p) => p.sha && isAncestor(place, main.sha!, p.sha)) ? main.sha : undefined;
}

/** 合出来的东西由什么决定：合了哪些提交，先跑了什么 setup。 */
export const inputsOf = (parts: readonly Part[], plan: Plan): readonly string[] => [...parts.map((p) => p.sha ?? "").sort(), `setup ${plan.setup}`];
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 合好的目录里，不是 orch 自己弄出来的东西。有的话既不能拿它算数，也不能删。 */
export function foreignIn(place: Place, final: FinalState): readonly string[] {
  if (final.merging) return [];
  const at = runAt(place, ["git", "-C", final.worktree, "symbolic-ref", "-q", "HEAD"]).out;
  const diff = diffSnapshots(final.left ?? { head: final.sha, dirty: [] }, snapshotAt(place, final.worktree));
  return [
    ...(at === `refs/heads/${final.branch}` ? [] : [`检出的是 ${at.replace("refs/heads/", "") || "一个单独的提交"}，不是 ${final.branch}`]),
    ...(diff && diff.headFrom !== diff.headTo ? [`有新提交 ${diff.headTo.slice(0, 12)}`] : []),
    ...(diff?.appeared ?? []),
    ...(diff?.vanished ?? []).map((l) => `${l}（验证命令留下的，现在没了）`),
    // 命令改过的文件，人又接着改了：清单看不出来
    ...(final.left && contentAt(final.worktree) !== final.left.content ? [`内容和验证命令跑完时不一样了${final.left.dirty.length > 0 ? `，命令改过的有：${final.left.dirty.map((l) => l.slice(3)).join("、")}` : ""}`] : []),
  ];
}

export const doneTasks = (plan: Plan, units: readonly Unit[]): readonly PlanTask[] => plan.tasks.filter((t) => plan.writers.has(t.id) && DONE_STATES.includes(units.find((u) => u.id === t.id)?.state ?? ""));
/** 整体验证要跑的命令。计划里写了总的 verify 就只跑它：几个任务的命令往往互相包含，逐个跑等于把同一批测试跑几遍。 */
export const commandsOf = (plan: Plan, units: readonly Unit[]): readonly string[] => [...new Set([...(plan.setup ? [plan.setup] : []), ...(plan.verify ? [plan.verify] : doneTasks(plan, units).map((t) => t.verify))])];
/** 有了总的 verify，没有单独重跑的那些任务：总命令盖没盖住它们，程序看不出来，要说出来。 */
export const notRerun = (plan: Plan, units: readonly Unit[]): readonly PlanTask[] => doneTasks(plan, units).filter((t) => !commandsOf(plan, units).includes(t.verify));

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
export const goalLines = (plan: Plan): readonly string[] => plan.acceptance.map((g) => `- ${oneLine(g.text)}`);

/** 核对现在这个提交、现在这些标准的那次评审。提交变了、标准改了，之前的就不算。 */
export function reviewOf(s: RunState, plan: Plan, sha: string): Worker | undefined {
  const w = currentWorkers(s.tasks[FINAL]).at(-1);
  return w && w.sha === sha && same(w.acceptance, acceptanceItems(`ACCEPTANCE\n${goalLines(plan).join("\n")}`)) ? w : undefined;
}

export function goalsHold(s: RunState, plan: Plan, units: readonly Unit[], ledger: string, sha: string): boolean {
  if (plan.acceptance.length === 0) return true;
  const row = lastVerdict(ledger, FINAL);
  return reviewOf(s, plan, sha)?.recorded !== undefined && units.some((u) => u.id === FINAL && u.state === "verified")
    && row !== undefined && row.head_sha === sha && PASSED.includes(row.conclusion);
}

/**
 * 整体验证过的那份代码已经进了主线，做成的任务都在里面。落地以后主线就变了，不能因为这个又要求验一遍。
 * 主线之后又往前走的，不是这轮的东西；用 squash 合的，提交号对不上就比内容。
 */
export function landedWhole(place: Place, s: RunState, plan: Plan, units: readonly Unit[], ledger: string): boolean {
  const { final } = s;
  if (!final?.sha || final.inputs.at(-1) !== inputsOf([], plan).at(-1)) return false;
  const tree = (ref: string) => { const r = runAt(place, ["git", "-C", place.repo, "rev-parse", "--verify", "-q", `${ref}^{tree}`]); return r.code === 0 ? r.out : undefined; };
  const inMain = isAncestor(place, final.sha, "HEAD") || (tree("HEAD") !== undefined && tree("HEAD") === tree(final.sha));
  return inMain && doneTasks(plan, units).every((t) => { const sha = lastVerdict(ledger, t.id)?.head_sha; return sha !== undefined && sha !== "" && isAncestor(place, sha, final.sha); })
    && commandsOf(plan, units).every((c) => final.passed.includes(c)) && goalsHold(s, plan, units, ledger, final.sha);
}

/** 现在这些代码整体验过没有。验过以后又多了任务、主线又往前走了、标准改了，都不算。 */
export function wholeVerified(place: Place, s: RunState, plan: Plan, units: readonly Unit[], ledger: string): boolean {
  const { final } = s;
  if (landedWhole(place, s, plan, units, ledger)) return true;
  return final !== undefined && final.sha !== "" && same(inputsOf(wholeOf(place, plan, units, ledger).parts, plan), final.inputs)
    && commandsOf(plan, units).every((c) => final.passed.includes(c)) && goalsHold(s, plan, units, ledger, final.sha);
}

/** 计划和任务清单对不上的，合出来就会漏。 */
export function strayTasks(cfg: Config, plan: Plan, units: readonly Unit[]): { readonly unlisted: readonly string[]; readonly unplanned: readonly string[] } {
  const reads = (u: Unit) => cfg.roles[u.role]?.read_only ?? false;
  return {
    unlisted: plan.tasks.filter((t) => !units.some((u) => u.id === t.id)).map((t) => t.id),
    // 合并了的已经在主线里；没做成的、只读的没有代码可合
    unplanned: units.filter((u) => u.id !== FINAL && !plan.tasks.some((t) => t.id === u.id) && !["landed", "failed", "abandoned"].includes(u.state) && !reads(u)).map((u) => u.id),
  };
}

/** 整体核对说要修时怎么办：没有原来的实现者可以发回，写成新任务。 */
export const fixHint = (mainSha: string | undefined): string => `把修复写成一个新任务加进 plan.toml（deps 写涉及的任务，它的分支会自动接在它们后面）${mainSha ? `，brief 里写明第一步先合并主线的 ${mainSha.slice(0, 12)}：主线后来的改动不在它的分支里` : ""}；orch plan、orch design、orch spawn，到 verified 以后再运行一次 orch verify`;

/** 这个任务是不是整体验证。是就返回要修时怎么办，别的任务返回空。 */
export const finalFixHint = (s: RunState, task: string): string | undefined => (task === FINAL && s.final ? fixHint(s.final.main) : undefined);

/** 正在跑的 orch verify 的进程号；没有就是空。 */
export function verifyingIn(s: RunState): number | undefined {
  if (!s.verifying) return undefined;
  const { pid, started } = s.verifying;
  return startOf(pid) === started && alive(pid) ? pid : undefined;
}
/** 进程的启动时间；进程不在了、或者 ps 用不了，就是空的。语言和时区固定住，在哪个终端里查都一样。 */
export const startOf = (pid: number): string => sh(["env", "LC_ALL=C", "TZ=UTC", "ps", "-o", "lstart=", "-p", String(pid)]).out.trim();

/** 连着几次核对都说要修。代码每变一次就要重新核对，累计次数说明不了什么。 */
export function fixStreak(s: RunState): number {
  const done = currentWorkers(s.tasks[FINAL]);
  return done.length - 1 - done.findLastIndex((w) => w.recorded?.conclusion !== "fix" || w.recorded.waived);
}
