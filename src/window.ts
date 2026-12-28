import { Exit } from "./errors";
import { tabTitle } from "./naming";
import type { RunState } from "./state";
import { json, run } from "./sys";

// Herdr 窗口：找空间、改 tab 和 pane 的名字。窗口只是给人看的，账本不靠它。

export interface LsTab { id: string; name: string; active?: boolean; terminals: { terminal: string; pane: string }[] }
export interface LsSpace { id: string; active?: boolean; tabs: LsTab[] }

export function findHome(terminal: string): { space: string; tab: string } {
  const ls = json<{ spaces: LsSpace[] }>(["herdr-app", "ls"]);
  for (const sp of ls.spaces) {
    const tab = sp.tabs.find((t) => t.terminals.some((x) => x.terminal === terminal));
    if (tab) return { space: sp.id, tab: tab.id };
  }
  throw new Exit("SPACE_NOT_FOUND", `在 herdr-app ls 里找不到终端 ${terminal} 所在的空间`);
}

export function tabAlive(tab: string): boolean {
  const ls = json<{ spaces: LsSpace[] }>(["herdr-app", "ls"]);
  return ls.spaces.some((sp) => sp.tabs.some((t) => t.id === tab));
}

export function rename(kind: "tab" | "pane", id: string, name: string): boolean {
  const cmd = kind === "tab"
    ? ["herdr-app", "do", "tab.rename", "--id", id, "--name", name]
    : ["herdr-app", "do", "pane.rename", "--pane", id, "--name", name];
  return run(cmd).code === 0;
}

/** tab 名跟着阶段走，done 时顺便收起。窗口只是给人看的，改不成不影响记账。 */
export function showStage(s: RunState, task: string, stage: string): boolean {
  const t = s.tasks[task];
  if (!t?.tab) return false;
  const ok = rename("tab", t.tab, tabTitle(task, t.title, stage));
  if (stage === "done") run(["herdr-app", "do", "tab.settle", "--id", t.tab]);
  return ok;
}
