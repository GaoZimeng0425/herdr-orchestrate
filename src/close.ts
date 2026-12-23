import type { Config } from "./config";
import { isReview, loadConfig, unitsText } from "./context";
import { unitRow } from "./ledger";
import { readiness, type TerminalInfo } from "./ready";
import { loadState, updateState, withWorker, type RunState, type Worker } from "./state";
import { json, run } from "./sys";
import type { LsSpace } from "./window";

// 活干完的 worker 关掉：开着只占窗口，还让人以为它有事。结果、分支、worktree 都在；屏幕内容 hc read 也还读得到，orch clean 才清掉。

/** 任务有了结局，谁都不用留。 */
const ENDED = ["verified", "landed", "failed", "abandoned"];

/** replaced：已经换人接手，它不能再动那个目录，在不在干活都关 */
export type Finished = "done" | "replaced";

/** 这个 worker 的活干完没有。实现者交了不算完：评审说要修还要找它，到 verified 才算。 */
export function finishedAs(cfg: Config, s: RunState, units: string, task: string, w: Worker): Finished | undefined {
  const row = unitRow(units, task);
  const role = cfg.roles[w.role];
  // 还欠着结果的（包括停下来问了、在等答复的）不算完
  if (!s.tracked || w.closed || w.owes !== undefined || !row || !role) return undefined;
  if (ENDED.includes(row.state ?? "")) return "done";
  if (isReview(role)) return w.recorded && (w.recorded.conclusion !== undefined || w.recorded.failed) ? "done" : undefined;
  // 来帮忙的调研，交了、读过了就完了；任务本身就是调研的，等 orch accept
  if (role.read_only) return row.role !== w.role && w.recorded ? "done" : undefined;
  return row.terminal !== w.address ? "replaced" : undefined;
}

/** 用户眼前的那个 tab 里的终端。查不到就当没有：窗口只是给人看的。 */
function onScreen(): readonly string[] {
  try {
    return json<{ spaces: LsSpace[] }>(["herdr-app", "ls"]).spaces.filter((sp) => sp.active).flatMap((sp) => sp.tabs).filter((t) => t.active).flatMap((t) => t.terminals.map((x) => x.terminal));
  } catch {
    return [];
  }
}

/**
 * 关掉活干完的，返回关了哪些。还在收尾（写完结果、正在发消息）的、状态查不到的、用户正看着的，这次不关，下一条 orch 命令再看。
 */
export function closeFinished(repo: string, runName: string): readonly string[] {
  const s = loadState(repo, runName);
  if (!s.tracked) return [];
  const cfg = loadConfig(repo);
  const units = unitsText(repo, runName);
  const over = Object.entries(s.tasks).flatMap(([task, t]) => t.workers.flatMap((w) => {
    const why = finishedAs(cfg, s, units, task, w);
    return why ? [{ task, w, why }] : [];
  }));
  if (over.length === 0) return [];
  const watched = onScreen();
  const gone = over.filter(({ w, why }) => {
    const got = run(["hc", "get", "--json", w.address]);
    const state = got.code === 3 ? "exited" : got.code === 0 ? readiness(JSON.parse(got.out) as TerminalInfo) : "unknown";
    if (state === "exited") return true;
    if (state === "unknown" || (state === "booting" && why !== "replaced") || watched.includes(w.address)) return false;
    return run(["hc", "kill", w.address]).code === 0;
  });
  if (gone.length > 0) {
    updateState(repo, runName, (now) => gone.reduce((acc, { task, w }) => {
      const latest = acc.tasks[task]?.workers.find((x) => x.address === w.address);
      return latest ? withWorker(acc, task, { ...latest, closed: true }) : acc;
    }, now));
  }
  return gone.map(({ w }) => w.address);
}
