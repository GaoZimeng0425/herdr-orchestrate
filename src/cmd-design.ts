import type { Args } from "./args";
import { loadConfig, loadPlan, loadUnits, need, repoRoot, unitsText } from "./context";
import { changedParts, designPath, designProblems, parseDesign, readDesign, settledOf, type Part } from "./design";
import { Exit } from "./errors";
import { unitRow } from "./ledger";
import { BUSY_STATES, DONE_STATES } from "./plan";
import { viaOf, whereIs } from "./send";
import { loadState, updateState, type RunState } from "./state";

// orch design：技术方案定下来了。校验 design.md，记下是哪一版，说清楚谁要知道它变了。

/** 正在做的任务，方案变了：给它的那条命令。要它停、它已经停下来在问的，不用再说。 */
function tellLine(repo: string, s: RunState, p: Part): string | undefined {
  const address = unitRow(unitsText(repo, s.run), p.id)?.terminal;
  const w = s.tasks[p.id]?.workers.find((x) => x.address === address);
  if (p.kind === "open" && w?.recorded?.blocked) return undefined;
  const file = whereIs(designPath(repo, s.run), w ? viaOf(loadConfig(repo), w) : undefined);
  const text: Record<Part["kind"], string> = {
    open: "技术方案要重新定，先停在这里：提交 wip，写好结果文件（outcome 填 blocked，questions 写「等新的技术方案」），等新的指令",
    follow: `技术方案改了：重读 ${file} 的「方向」和「${p.id}」，照新的改`,
    small: `技术方案改了：${p.id} 不用再照方案做，原因见 ${file} 的「${p.id}」，按 brief 做`,
  };
  return `  orch tell ${s.run} ${p.id} ${w?.role ?? "<角色>"} --text "${text[p.kind]}"`;
}

export function cmdDesign(args: Args): void {
  const runName = need(args.pos[0], "run");
  const repo = repoRoot();
  const s = loadState(repo, runName);
  if (!s.design) throw new Exit("DESIGN_NOT_USED", `编排 ${runName} 是加这一步之前建的，不用定方案，照常 orch spawn。用户要改成先定方案的，才运行 orch init ${runName} --design <deep|light>：之后每个还要起的任务，都得在 design.md 里有一节`);
  const plan = loadPlan(repo, runName);
  const path = designPath(repo, runName);
  const text = readDesign(repo, runName);
  const d = parseDesign(text);
  const problems = designProblems(d, plan.tasks.filter((t) => plan.writers.has(t.id)).map((t) => t.id), plan.tasks.map((t) => t.id));
  if (problems.length > 0) throw new Exit("BAD_DESIGN", [`${path} 有 ${problems.length} 处问题，改完再运行一次（格式见 references/design.md）：`, ...problems.map((p) => `  - ${p}`)].join("\n"));

  const settled = settledOf(text, d);
  const changed = changedParts(s.design.settled, settled, d);
  updateState(repo, runName, (now) => ({ ...now, design: { ...now.design!, settled } }));

  const units = loadUnits(repo, runName);
  const at = (states: readonly string[]) => changed.filter((p) => states.includes(units.find((u) => u.id === p.id)?.state ?? ""));
  const tells = at(BUSY_STATES).flatMap((p) => tellLine(repo, s, p) ?? []);
  const done = at(DONE_STATES);
  const of = (kind: Part["kind"]) => d.parts.filter((p) => p.kind === kind);
  const ids = (parts: readonly Part[]) => parts.map((p) => p.id).join("、");
  const small = of("small");
  process.stdout.write([
    `技术方案定了（${s.design.depth === "deep" ? "深参与" : "浅参与"}）。照方案做的：${ids(of("follow")) || "无"}；不用方案的：${ids(small) || "无"}。`,
    ...(s.design.depth === "deep" && small.length > 0 ? ["深参与时，不用方案的只能是错别字和一两行的改动；别的都要用户点过头。"] : []),
    ...(of("open").length > 0 ? ["还待定的，先不能起：", ...of("open").map((p) => `  ${p.id}  ${p.text}`)] : []),
    ...(tells.length > 0 ? ["这些正在做，方案变了，要告诉它（在评审的，等评审回来再发）：", ...tells] : []),
    ...(done.length > 0 ? [`这些已经做完，方案变了：${ids(done)}。代码要跟着改的，写成新任务。`] : []),
    `下一步：orch ready ${runName}`,
  ].join("\n") + "\n");
}
