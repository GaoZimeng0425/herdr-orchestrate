import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, type Rig } from "./testkit";

// 活干完的 worker 自动关掉；还要用的、还在收尾的、用户正看着的不关。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;

beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "plan", "--design", "light").code).toBe(0);
  rig.put(".orch/r/plan.toml", `goal = "g"\n[[tasks]]\nid = "A"\ntitle = "登录"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n[[tasks]]\nid = "R"\ntitle = "调研"\nrole = "explorer"\ndeps = []\n`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
});
afterEach(() => rig.dispose());

const spawn = (id: string, role: string, ...more: string[]) => {
  const r = rig.orch("spawn", "r", id, role, "--brief", BRIEF, "--title", "t", ...more);
  expect(r.err).toBe("");
  return (JSON.parse(r.out) as { address: string }).address;
};
const review = (sha: string) => spawn("A", "reviewer", "--sha", sha, "--task-brief", BRIEF);
function commit(): string {
  const dir = `${rig.root}/repo-A`;
  rig.sh(["sh", "-c", "echo x >> code.txt && git add -A && git commit -q -m v"], dir);
  return rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
}
const MAJOR = [{ file: "a.ts", line: 1, severity: "major", summary: "没变灰", evidence: "x" }];
const verdict = (n: number, sha: string, findings: object[], extra = {}) => {
  rig.put(`.orch/r/results/A-reviewer-${n}.json`, JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings, coverage: [{ n: 1, status: "pass", evidence: "看过" }], ...extra }));
  return rig.orch("result", "r", "A", "reviewer");
};
const result = (id: string, role: string, outcome = "succeeded") => {
  rig.put(`.orch/r/results/${id}-${role}-1.json`, JSON.stringify({ task: id, role, outcome }));
  return rig.orch("result", "r", id, role);
};
const killed = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("kill ")).map((l) => l.slice(5));
/** 这个终端还在干活 */
const working = (address: string) => rig.stub("hc", `if [ "$1" = get ] && [ "$3" = ${address} ]; then echo '{"state":"live","status":{"state":"working"}}'; exit 0; fi\n${rig.liveHc()}`);

test("a reviewer is closed once its verdict is read, the implementer stays for the fix", () => {
  const maker = spawn("A", "implementer");
  const sha = commit();
  result("A", "implementer");
  const reviewer = review(sha);
  const r = verdict(1, sha, MAJOR);
  expect(r.out).toContain(`已经关掉：${reviewer}`);
  expect(killed()).toEqual([reviewer]);
  expect(rig.orch("fix", "r", "A").err).toBe("");
  expect(rig.hcCalls()).toContain(`send --json ${maker} A 修复`);
  expect(killed()).toEqual([reviewer]);
});

test("everybody is closed when the task is verified, and only once", () => {
  const maker = spawn("A", "implementer");
  const sha = commit();
  result("A", "implementer");
  const reviewer = review(sha);
  verdict(1, sha, []);
  expect(killed().sort()).toEqual([maker, reviewer].sort());
  rig.orch("mark", "r", "A", "landed");
  rig.orch("result", "r", "A", "reviewer");
  expect(killed().length).toBe(2);
  // 分支和目录都还在
  expect(rig.sh(["git", "rev-parse", "orch/r/A"]).out.trim()).toBe(sha);
  expect(rig.sh(["test", "-d", `${rig.root}/repo-A`]).code).toBe(0);
});

test("work found after that goes to a new worker on the same branch", () => {
  spawn("A", "implementer");
  const sha = commit();
  result("A", "implementer");
  review(sha);
  verdict(1, sha, []);
  rig.stub("hc", `if [ "$1" = get ]; then echo '{"state":"finished"}'; exit 0; fi\n${rig.liveHc()}`);
  expect(rig.orch("tell", "r", "A", "implementer", "--text", "rebase").err).toContain("orch spawn r A implementer");
  rig.orch("mark", "r", "A", "fixing");
  rig.put(".orch/r/briefs/n.md", "颜色不对");
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md").err).toContain("orch spawn r A implementer");
  rig.stub("hc", rig.liveHc());
  spawn("A", "implementer");
  expect(rig.sh(["git", "rev-parse", "HEAD"], `${rig.root}/repo-A`).out.trim()).toBe(sha);
});

test("one that is still finishing up is closed by a later command", () => {
  spawn("A", "implementer");
  const sha = commit();
  result("A", "implementer");
  const reviewer = review(sha);
  working(reviewer);
  verdict(1, sha, MAJOR);
  expect(killed()).toEqual([]);
  rig.stub("hc", `if [ "$1" = wait ]; then sleep 1; echo '{"reason":"timeout"}'; exit 0; fi\n${rig.liveHc()}`);
  expect(rig.orch("wait", "r", "--timeout", "1").out).toContain(`已经关掉：${reviewer}`);
  expect(killed()).toEqual([reviewer]);
});

test("the one the user is looking at is left until they look elsewhere", () => {
  spawn("A", "implementer");
  const sha = commit();
  result("A", "implementer");
  const reviewer = review(sha);
  const looking = (active: boolean) => rig.stub("herdr-app", `[ "$1" = ls ] && echo '{"spaces":[{"id":"sp1","active":true,"tabs":[{"id":"tb1","name":"x","active":${!active},"terminals":[{"terminal":"t1","pane":"p1"}]},{"id":"tb2","name":"y","active":${active},"terminals":[{"terminal":"${reviewer}","pane":"p2"}]}]}]}'\nexit 0`);
  looking(true);
  verdict(1, sha, MAJOR);
  expect(killed()).toEqual([]);
  looking(false);
  rig.orch("result", "r", "A", "reviewer");
  expect(killed()).toEqual([reviewer]);
});

test("an implementer that was replaced is closed even while it works", () => {
  const first = spawn("A", "implementer");
  working(first);
  const second = spawn("A", "implementer", "--retry");
  expect(killed()).toEqual([first]);
  expect(second).not.toBe(first);
});

test("a reviewer that asked, or has to write its result again, stays", () => {
  spawn("A", "implementer");
  const sha = commit();
  result("A", "implementer");
  review(sha);
  expect(verdict(1, sha, [], { verdict: "好" }).code).toBe(1);
  expect(killed()).toEqual([]);
  verdict(1, sha, [], { outcome: "blocked", questions: ["选哪个"] });
  expect(killed()).toEqual([]);
});

test("research is closed when it was read for somebody else, or accepted for itself", () => {
  spawn("A", "implementer");
  const helper = spawn("A", "explorer");
  result("A", "explorer");
  expect(killed()).toEqual([helper]);
  const own = spawn("R", "explorer");
  result("R", "explorer");
  expect(killed()).toEqual([helper]);
  rig.orch("accept", "r", "R", "--reason", "抽查过出处");
  expect(killed()).toEqual([helper, own]);
});

test("an old ledger closes nobody", () => {
  spawn("A", "implementer");
  rig.editRun(({ tracked: _, ...s }) => s);
  rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF);
  expect(killed()).toEqual([]);
});
