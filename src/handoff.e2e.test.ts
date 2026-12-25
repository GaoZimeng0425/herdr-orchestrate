import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, type Rig } from "./testkit";

// 交接：协调者的决定传得到评审者，读过没处理的看得见，少写几栏的不用整轮重评。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;
beforeEach(() => { rig = makeRig(); });
afterEach(() => rig.dispose());

function setup(role = "implementer"): void {
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  rig.put(".orch/r/plan.toml", `goal = "g"\n[[tasks]]\nid = "A"\ntitle = "登录"\nrole = "${role}"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().err).toBe("");
  expect(rig.orch("spawn", "r", "A", role, "--brief", BRIEF, "--title", "登录").err).toBe("");
}
function commit(): string {
  rig.sh(["sh", "-c", "echo x >> code.txt && git add -A && git commit -q -m v"], `${rig.root}/repo-A`);
  return rig.sh(["git", "rev-parse", "HEAD"], `${rig.root}/repo-A`).out.trim();
}
const handIn = (role: string, n: number, extra: object) => rig.put(`.orch/r/results/A-${role}-${n}.json`, JSON.stringify({ task: "A", role, outcome: "succeeded", questions: [], ...extra }));
const read = (role: string) => rig.orch("result", "r", "A", role);
const review = (sha: string) => rig.orch("spawn", "r", "A", "reviewer", "--sha", sha, "--task-brief", BRIEF, "--brief", BRIEF);
const MAJOR = { file: "a.ts", line: 3, severity: "major", summary: "没变灰", evidence: "x" };
const judged = (sha: string, findings: object[], more: object = {}) => ({ verdict: "live-verified", head_sha: sha, findings, coverage: [{ n: 1, status: findings.length > 0 ? "fail" : "pass", evidence: "走了一遍" }], ...more });
const ready = () => rig.orch("ready", "r").out;
/** 最近一次发给评审者的内容 */
const lastSent = () => rig.hcCalls().split("\nrun ").at(-1)!;

/** 评审说要修，已经发给实现者，带着协调者的话 */
function fixedWithNote(): string {
  setup();
  const first = commit();
  handIn("implementer", 1, { head_sha: first });
  read("implementer");
  review(first);
  handIn("reviewer", 1, judged(first, [MAJOR]));
  read("reviewer");
  rig.put("note.md", "第 1 条不用修");
  expect(rig.orch("fix", "r", "A", "--note", "note.md").err).toBe("");
  const next = commit();
  handIn("implementer", 1, { head_sha: next });
  read("implementer");
  return next;
}

test("the next reviewer is told what the coordinator decided", () => {
  const sha = fixedWithNote();
  expect(review(sha).err).toBe("");
  expect(lastSent()).toContain("协调者的决定");
  expect(lastSent()).toContain("briefs/A-fix1.md");
  expect(rig.store("briefs/A-fix1.md")).toContain("第 1 条不用修");
});

test("answers to a question reach the reviewer, instructions to a reviewer do not", () => {
  setup();
  handIn("implementer", 1, { outcome: "blocked", questions: ["变灰还是隐藏"] });
  read("implementer");
  expect(rig.orch("tell", "r", "A", "implementer", "--text", "改成隐藏").err).toBe("");
  const sha = commit();
  handIn("implementer", 1, { head_sha: sha });
  read("implementer");
  review(sha);
  expect(lastSent()).toContain("- 改成隐藏");
  rig.orch("tell", "r", "A", "reviewer", "--text", "重写格式");
  handIn("reviewer", 1, judged(sha, [MAJOR]));
  read("reviewer");
  rig.orch("fix", "r", "A");
  const next = commit();
  handIn("implementer", 1, { head_sha: next });
  read("implementer");
  review(next);
  expect(lastSent()).toContain("- 改成隐藏");
  expect(lastSent()).not.toContain("重写格式");
});

test("a task nobody works on is listed with what to do, at every stage", () => {
  setup();
  expect(ready()).not.toContain("等你动手");
  const sha = commit();
  handIn("implementer", 1, { head_sha: sha, questions: ["要不要动画"] });
  expect(read("implementer").out).toContain("下一步：implementer 交了，还没起评审");
  expect(ready()).toContain("等你动手");
  review(sha);
  expect(ready()).not.toContain("等你动手");
  handIn("reviewer", 1, judged(sha, [], { verdict: "verifier-blocked" }));
  read("reviewer");
  expect(ready()).toContain("验证被环境挡住了");
  review(sha);
  handIn("reviewer", 2, judged(sha, [MAJOR]));
  read("reviewer");
  expect(ready()).toContain("还没发给实现者：orch fix r A");
  rig.orch("fix", "r", "A");
  expect(ready()).not.toContain("等你动手");
  const next = commit();
  handIn("implementer", 1, { head_sha: next });
  read("implementer");
  expect(ready()).toContain("修复交了，还没重新评审");
});

test("a reported failure is listed until it is given out again", () => {
  setup();
  handIn("implementer", 1, { outcome: "failed" });
  read("implementer");
  expect(ready()).toContain("报了失败");
  expect(rig.orch("spawn", "r", "A", "implementer", "--retry", "--brief", BRIEF).err).toBe("");
  expect(ready()).not.toContain("报了失败");
});

test("a review that left something out is completed by the same reviewer", () => {
  setup();
  const sha = commit();
  handIn("implementer", 1, { head_sha: sha });
  read("implementer");
  review(sha);
  const { file: _, ...noFile } = MAJOR;
  handIn("reviewer", 1, judged(sha, [noFile]));
  const r = read("reviewer");
  expect(r.code).toBe(1);
  expect(r.err).toContain("orch tell r A reviewer --note");
  expect(rig.store("results/A-reviewer-1-problems.md")).toContain("缺 file");
  expect(rig.orch("tell", "r", "A", "reviewer", "--note", `${rig.repo}/.orch/r/results/A-reviewer-1-problems.md`).err).toBe("");
  handIn("reviewer", 1, judged(sha, [MAJOR]));
  expect(read("reviewer").err).toBe("");
  expect(rig.unit("A")?.state).toBe("fixing");
});

test("a review of another commit still has to be done again", () => {
  setup();
  const old = commit();
  const sha = commit();
  handIn("implementer", 1, { head_sha: sha });
  read("implementer");
  review(sha);
  handIn("reviewer", 1, judged(old, []));
  const r = read("reviewer");
  expect(r.err).toContain("打回重评");
  expect(r.err).not.toContain("orch tell");
  // 照它说的做，新的评审起得来
  expect(r.err).toMatch(/hc kill t92\n\s+orch spawn r A reviewer/);
  rig.stub("hc", `[ "$1 $3" = "get t92" ] && exit 3\n${rig.liveHc()}`);
  expect(review(sha).err).toBe("");
});

test("the list for whoever takes over does not send them to the old result file", () => {
  fixedWithNote();
  expect(rig.store("briefs/A-fix1.md")).toContain("换了人接手的不要写到它里面");
});

test("a helper's research is not a reason to accept the task; the task's own research is", () => {
  setup();
  rig.orch("spawn", "r", "A", "explorer", "--brief", BRIEF);
  handIn("explorer", 1, {});
  const r = read("explorer");
  expect(r.out).toContain("它是来帮忙的");
  expect(r.out).not.toContain("orch accept");
  rig.dispose();
  rig = makeRig();
  setup("explorer");
  handIn("explorer", 1, {});
  expect(read("explorer").out).toContain("运行 orch accept r A");
  expect(ready()).toContain("调研交了");
});

test("the command to go on with points at the brief that was used, wherever it is", () => {
  setup();
  rig.put("elsewhere/b.md", "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", "elsewhere/b.md").err).toBe("");
  const sha = commit();
  handIn("implementer", 2, { head_sha: sha });
  read("implementer");
  expect(ready()).toContain(`--task-brief ${rig.repo}/elsewhere/b.md `);
});
