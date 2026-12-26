import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { RunState } from "./state";
import { makeRig, type Rig } from "./testkit";

// 技术方案：开编排时问参与多深；方案没定，会改代码的 worker 起不来；定好的交给实现者和评审者。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;
beforeEach(() => { rig = makeRig(); });
afterEach(() => rig.dispose());

const task = (id: string, role = "implementer") => `[[tasks]]\nid = "${id}"\ntitle = "任务${id}"\nrole = "${role}"\ndeps = []\nfiles = ["src/${id}/"]\nverify = "true"\n`;
function setup(depth = "light"): void {
  expect(rig.orch("init", "r", "--mode", "auto", "--design", depth).err).toBe("");
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  plan(task("A"), task("B"));
}
function plan(...tasks: string[]): void {
  rig.put(".orch/r/plan.toml", `goal = "g"\n${tasks.join("")}`);
  expect(rig.orch("plan", "r").err).toBe("");
}
const HEAD = "## 方向\n用现成的解码库\n\n## 没选的\n自己写：没人维护\n\n## 用户定的\n- 用库\n\n## 各任务\n\n";
const design = (parts: Record<string, string>, head = HEAD) => rig.put(".orch/r/design.md", head + Object.entries(parts).map(([id, text]) => `### ${id}\n${text}\n`).join("\n"));
const settle = () => rig.orch("design", "r");
const spawn = (id: string, role = "implementer", ...more: string[]) => rig.orch("spawn", "r", id, role, "--brief", BRIEF, "--title", "t", ...more);
/** 最近一次发给 worker 的整条消息 */
const lastSent = () => rig.hcCalls().split(/^send /m).at(-1)!;
function commit(id: string): string {
  const dir = `${rig.root}/repo-${id}`;
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "v"], dir);
  return rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
}

test("a new run asks how deep the user wants to be in the design, once", () => {
  const unasked = rig.orch("init", "r");
  expect(unasked.code).toBe(64);
  // 两件事一次问完
  expect(unasked.err).toContain("--mode");
  expect(unasked.err).toContain("--design");
  expect(rig.exists("run.json")).toBe(false);
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "some").code).toBe(64);

  expect(JSON.parse(rig.orch("init", "r", "--mode", "auto", "--design", "deep").out).design).toBe("deep");
  // 接手时不再问
  expect(JSON.parse(rig.orch("init", "r").out).design).toBe("deep");
});

test("a run started before this existed is neither asked nor held back", () => {
  setup();
  rig.editRun(({ design: _, ...s }) => s);
  expect(rig.orch("init", "r").err).toBe("");
  expect(spawn("A").err).toBe("");
  // 照着新规则去定方案，也不会把这一轮拉进来
  const old = rig.orch("design", "r");
  expect(old.code).toBe(1);
  expect(old.err).toContain("不用定方案");
});

test("nobody writes code until the design is settled, but the architect can look around", () => {
  expect(rig.orch("init", "r", "--mode", "bypass", "--design", "light").code).toBe(0);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  plan(task("design", "architect"));
  expect(spawn("design", "architect").err).toBe("");

  plan(task("design", "architect"), task("A"), task("B"));
  const early = spawn("A");
  expect(early.code).toBe(1);
  expect(early.err).toContain("技术方案还没定");
  expect(early.err).toContain("orch design r");
  const waiting = rig.orch("ready", "r").out;
  expect(waiting).toContain("现在没有可以起的");
  expect(waiting).toContain("技术方案还没定");

  design({ A: "会话存数据库", B: "不用方案：改一个错别字" });
  // 写了没定，不算
  expect(spawn("A").code).toBe(1);
  expect(settle().err).toBe("");
  expect(rig.orch("ready", "r").out).toContain("现在可以起：\n  A\n  B");
  expect(spawn("A").err).toBe("");
});

test("the architect stays around until the design is settled: accepting it would close its terminal", () => {
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "deep").code).toBe(0);
  rig.put(BRIEF, "GOAL x\n");
  plan(task("design", "architect"));
  expect(spawn("design", "architect").err).toBe("");
  rig.put(".orch/r/results/design-architect-1.json", JSON.stringify({ task: "design", role: "architect", outcome: "succeeded" }));
  for (const out of [rig.orch("result", "r", "design", "architect").out, rig.orch("ready", "r").out]) {
    expect(out).toContain("references/design.md");
    expect(out).toContain("定好以后再 orch accept r design");
  }
});

test("the design a task follows reaches its implementer and its reviewer", () => {
  setup();
  design({ A: "会话存数据库", B: "不用方案：改一个错别字" });
  settle();

  spawn("A");
  expect(lastSent()).toContain("会话存数据库");
  expect(lastSent()).toContain(`${rig.repo}/.orch/r/design.md`);
  expect(lastSent()).not.toContain("改一个错别字");
  expect(spawn("A", "reviewer", "--sha", commit("A"), "--task-brief", BRIEF).err).toBe("");
  expect(lastSent()).toContain("会话存数据库");
  expect(lastSent()).toContain("对不上");

  spawn("B");
  expect(lastSent()).not.toContain("## DESIGN");
});

test("whoever checks the finished whole is pointed at the design", () => {
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  plan('[[acceptance]]\nid = "G"\ntext = "登录后看到名字"\ntasks = ["A"]\n', task("A"));
  design({ A: "会话存数据库" });
  settle();
  spawn("A");
  const sha = commit("A");
  spawn("A", "reviewer", "--sha", sha, "--task-brief", BRIEF);
  rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "live-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }] }));
  rig.orch("result", "r", "A", "reviewer");
  expect(rig.orch("verify", "r").err).toBe("");
  expect(rig.store("briefs/final-1.md")).toContain(`${rig.repo}/.orch/r/design.md`);
});

test("orch design reports every gap at once and settles nothing", () => {
  setup();
  design({ A: "会话存数据库", C: "多出来的" }, "## 方向\n\n## 各任务\n");
  const r = settle();
  expect(r.code).toBe(1);
  for (const s of ["「方向」", "「没选的」", "「用户定的」", "B", "C"]) expect(r.err).toContain(s);
  expect(spawn("A").code).toBe(1);
});

test("a changed design holds new workers until it is settled again, and says who has to be told", () => {
  setup();
  design({ A: "会话存数据库", B: "读同一张表" });
  settle();
  spawn("A");
  design({ A: "会话存内存", B: "读同一张表" });
  const stale = spawn("B");
  expect(stale.code).toBe(1);
  expect(stale.err).toContain("orch design r");

  const again = settle().out;
  expect(again).toContain("orch tell r A implementer");
  expect(again).not.toContain("orch tell r B");
  expect(spawn("B").err).toBe("");

  // 方向变了，照方案做的都要知道
  design({ A: "会话存内存", B: "读同一张表" }, HEAD.replace("用现成的解码库", "换一个库"));
  const turned = settle().out;
  expect(turned).toContain("orch tell r A implementer");
  expect(turned).toContain("orch tell r B implementer");
  // 没变的再定一次，谁都不用告诉
  expect(settle().out).not.toContain("orch tell");
});

test("a task whose design is still open waits while the others go on", () => {
  setup();
  design({ A: "待定：库不支持动图，等用户选", B: "读同一张表" });
  expect(settle().out).toContain("A");
  const open = spawn("A");
  expect(open.code).toBe(1);
  expect(open.err).toContain("库不支持动图");
  expect(spawn("B").err).toBe("");
  expect(rig.orch("ready", "r").out).toContain("库不支持动图");
});

test("a task whose design is reopened is stopped: no review, no late delivery", () => {
  setup();
  design({ A: "会话存数据库", B: "读同一张表" });
  settle();
  spawn("A");
  spawn("B");
  design({ A: "待定：库不支持动图", B: "待定：等 A" });
  const { out } = settle();
  // 停下来要交结果：不写明填什么，填了 succeeded 就会被拿去评审
  expect(out).toMatch(/orch tell r A implementer .*outcome 填 blocked/);

  const sha = commit("A");
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", branch: "orch/r/A", head_sha: sha, questions: [], deviations: [] }));
  rig.stub("hc", `if [ "$1" = wait ]; then sleep 1; echo '{"reason":"timeout"}'; exit 0; fi\n${rig.liveHc()}`);
  const waited = rig.orch("wait", "r", "--timeout", "1").out;
  expect(waited).not.toContain("自动起了评审");
  expect(waited).toContain("库不支持动图");
  const review = spawn("A", "reviewer", "--sha", sha, "--task-brief", BRIEF);
  expect(review.code).toBe(1);
  expect(review.err).toContain("库不支持动图");

  // 起来了、任务还没送到的，也不补发
  rig.editRun((s) => {
    const tasks = s.tasks as RunState["tasks"];
    return { ...s, tasks: { ...tasks, B: { ...tasks.B!, workers: tasks.B!.workers.map((w) => ({ ...w, delivered: false })) } } };
  });
  expect(rig.orch("deliver", "r", "B", "implementer").err).toContain("等 A");
});

test("someone who already stopped to ask is not told to stop again, only what was decided", () => {
  setup();
  design({ A: "会话存数据库", B: "读同一张表" });
  settle();
  spawn("A");
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "blocked", questions: ["库不支持动图"] }));
  rig.orch("result", "r", "A", "implementer");
  design({ A: "待定：库不支持动图", B: "读同一张表" });
  expect(settle().out).not.toContain("orch tell r A");
  design({ A: "换一个库", B: "读同一张表" });
  expect(settle().out).toContain("orch tell r A implementer");
});

test("nobody is sent off to follow a file that was never committed", () => {
  setup();
  design({ A: "照 plan/怎么做.md 的「标签」一节", B: "读同一张表" });
  settle();
  rig.put("plan/怎么做.md", "标签存在笔记里\n");
  const blind = spawn("A");
  expect(blind.code).toBe(1);
  expect(blind.err).toContain("还没提交");
  expect(blind.err).toContain("plan/");
  expect(rig.unit("A")?.state).toBe("ready");
  // 没提到的不拦；在仓库根目录里干活的看得到，也不拦
  expect(spawn("B").err).toBe("");
  expect(spawn("A", "explorer").err).toBe("");

  expect(spawn("A", "implementer", "--allow-uncommitted").err).toBe("");
  // brief 里提到的也算
  rig.put(BRIEF, "GOAL 照 plan/怎么做.md 做\nACCEPTANCE\n- 按钮变灰\n");
  rig.orch("mark", "r", "B", "abandoned");
  rig.orch("mark", "r", "B", "ready");
  expect(spawn("B").err).toContain("plan/");
  rig.sh(["git", "add", "plan"]);
  rig.sh(["git", "commit", "-q", "-m", "plan"]);
  expect(spawn("B").err).toBe("");
});

test("a task added later needs its own line in the design", () => {
  setup();
  design({ A: "会话存数据库", B: "读同一张表" });
  settle();
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A")}${task("B")}${task("C", "fixer")}`);
  expect(rig.orch("plan", "r").out).toContain("C");
  const missing = spawn("C", "fixer");
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("没有 C");
  expect(spawn("A").err).toBe("");
  // 计划里都没有的，先补计划：只补方案，orch design 不认
  expect(spawn("D").err).toContain("plan.toml");
});

test("moving from light to deep puts the design in front of the user again", () => {
  setup();
  design({ A: "会话存数据库", B: "读同一张表" });
  settle();
  expect(rig.orch("init", "r", "--design", "deep").err).toBe("");
  expect(spawn("A").code).toBe(1);
  settle();
  expect(spawn("A").err).toBe("");
  // 反过来不用重来
  rig.orch("init", "r", "--design", "light");
  expect(spawn("B").err).toBe("");
});
