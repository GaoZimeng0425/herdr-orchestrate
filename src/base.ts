import { Exit, fullShaAt } from "./context";
import { lastVerdict } from "./ledger";
import { DONE_STATES, sharedPaths, type Plan, type Unit } from "./plan";
import { mustAt, runAt, type Place } from "./remote";

// 新任务的分支从哪个提交开始。stack 落地时 verified 的代码还只在各自的分支上，不接上去，后面的任务就看不到前面的改动。

/** 要接上的一段代码：某个任务评审通过的提交，或者已经合并进去的主线。 */
export interface Part {
  readonly name: string;
  /** 这台仓库里没有这个提交，或者账本里查不到，就是空 */
  readonly sha?: string;
}

/** 该接在哪些任务后面：依赖（包括依赖的依赖），和改同一批文件、已经做完的。只读的任务没有代码可接。 */
export function predecessors(plan: Plan, units: readonly Unit[], id: string): readonly Unit[] {
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const task = byId.get(id);
  if (!task) return [];
  const upstream = new Set<string>();
  const visit = (deps: readonly string[]): void => deps.filter((d) => !upstream.has(d)).forEach((d) => { upstream.add(d); visit(byId.get(d)?.deps ?? []); });
  visit(task.deps);
  return units.filter((u) => {
    const other = byId.get(u.id);
    return other !== undefined && u.id !== id && plan.writers.has(u.id) && DONE_STATES.includes(u.state) && (upstream.has(u.id) || sharedPaths(task, other).length > 0);
  });
}

/** 接的是评审通过的那个提交，不是分支现在的样子：分支上可能又有了没评过的提交。 */
export function partsFor(place: Place, plan: Plan, units: readonly Unit[], ledger: string, id: string): readonly Part[] {
  const before = predecessors(plan, units, id);
  const verified = before.filter((u) => u.state === "verified").map((u): Part => {
    const row = lastVerdict(ledger, u.id);
    return { name: u.id, sha: row && ["pass", "accepted"].includes(row.conclusion) && row.head_sha ? fullShaAt(place, row.head_sha) : undefined };
  });
  return before.some((u) => u.state === "landed") ? [{ name: "主线", sha: fullShaAt(place, "HEAD") }, ...verified] : verified;
}

const isAncestor = (place: Place, a: string, b: string): boolean => runAt(place, ["git", "-C", place.repo, "merge-base", "--is-ancestor", a, b]).code === 0;

/** 明写了 --base 时，它没带上的那些。 */
export const missingFrom = (place: Place, parts: readonly Part[], base: string): readonly Part[] => parts.filter((p) => !p.sha || !isAncestor(place, p.sha, base));

/** 评审看的范围从哪开始。建分支时记的起点；后来 rebase 到更新的主线上了，就从新的主线算，不然别人合进去的也算成它改的。 */
export function reviewBase(place: Place, recorded: string, sha: string): string | undefined {
  const r = runAt(place, ["git", "-C", place.repo, "merge-base", "HEAD", sha]);
  const main = r.code === 0 && r.out !== sha ? r.out : undefined;
  if (!isAncestor(place, recorded, sha)) return main;
  return main && isAncestor(place, recorded, main) ? main : recorded;
}

/** 去掉已经包含在别的里面的，剩下的才要合。 */
function tips(place: Place, parts: readonly Part[]): readonly Required<Part>[] {
  const lost = parts.filter((p) => !p.sha).map((p) => p.name);
  if (lost.length > 0) {
    throw new Exit(1, `要接在 ${lost.join("、")} 后面，但${place.machine ? ` ${place.machine} 的` : "这个"}仓库里找不到它评审通过的提交。先把那个分支取到${place.machine ? "那台" : "本机"}，或者用 --base <提交> 写明从哪开始`);
  }
  const known = (parts as readonly Required<Part>[]).filter((p, i, all) => all.findIndex((q) => q.sha === p.sha) === i);
  return known.filter((p) => !known.some((q) => q !== p && isAncestor(place, p.sha, q.sha)));
}

/** 撤掉这一次刚建的目录和分支。只能用在刚建的上面：里面还没有任何人的东西。 */
export function dropBranch(place: Place, dir: string, branch: string): void {
  runAt(place, ["git", "-C", place.repo, "worktree", "remove", "--force", dir]);
  runAt(place, ["git", "-C", place.repo, "branch", "-D", branch]);
}

/** 在前面任务的代码上建任务分支。要接的不止一个就先合起来；合不拢的撤干净再报，不留半截。 */
export function branchFrom(place: Place, dir: string, branch: string, parts: readonly Part[]): void {
  const [first, ...rest] = tips(place, parts);
  mustAt(place, ["git", "-C", place.repo, "worktree", "add", dir, "-b", branch, ...(first ? [first.sha] : [])]);
  for (const p of rest) {
    const merged = runAt(place, ["git", "-C", dir, "merge", "--no-ff", "--no-edit", "-m", `接上 ${p.name}`, p.sha]);
    if (merged.code === 0) continue;
    const files = runAt(place, ["git", "-C", dir, "diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
    dropBranch(place, dir, branch);
    const all = [first!, ...rest];
    throw new Exit(1, [
      `要接在 ${all.map((x) => x.name).join("、")} 后面，合到 ${p.name} 时${files.length > 0 ? `冲突了：${files.join("、")}` : `失败了：${merged.err || merged.out}`}。没有起 worker。`,
      `让 worker 来合：带 --base ${first!.sha.slice(0, 12)} 再起一次，brief 里写明先合并 ${rest.map((x) => `${x.name}（${x.sha.slice(0, 12)}）`).join("、")}、怎么取舍`,
    ].join("\n"));
  }
}
