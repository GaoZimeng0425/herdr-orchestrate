import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, type Rig } from "./testkit";

// orch check：实现者最后那遍 verify 由 orch 跑、按提交记账，评审者看得到，同一个提交不用再跑一遍。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;
beforeEach(() => {
  rig = makeRig();
  // 能起终端，也能等：等一秒就到点
  rig.stub("hc", `if [ "$1" = wait ]; then sleep 1; exit 124; fi\n${rig.liveHc()}`);
});
afterEach(() => rig.dispose());

function setup(verify: string, mode = "auto"): void {
  expect(rig.orch("init", "r", "--mode", mode, "--design", "light").code).toBe(0);
  rig.put(".orch/r/plan.toml", `goal = "g"\n[[tasks]]\nid = "A"\ntitle = "登录"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = ${JSON.stringify(verify)}\n`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--title", "登录").err).toBe("");
}
const dir = () => `${rig.root}/repo-A`;
const count = () => rig.sh(["sh", "-c", `cat '${rig.root}/count' 2>/dev/null | wc -l`]).out.trim();
function commit(): string {
  rig.sh(["sh", "-c", "echo x >> a.txt && git add a.txt && git commit -q -m v"], dir());
  return rig.sh(["git", "rev-parse", "HEAD"], dir()).out.trim();
}
/** 像 worker 那样：带着标记，在自己的目录里跑 */
const check = () => rig.sh(["env", "ORCH_WORKER=1", rig.orchPath, "check", "r", "A", "--repo", rig.repo], dir());
/** 交结果，等评审自动起来，返回发给评审者的话 */
function review(sha: string): string {
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", head_sha: sha }));
  const before = rig.hcCalls().length;
  expect(rig.orch("wait", "r", "--timeout", "20").out).toContain("自动起了评审");
  return rig.hcCalls().slice(before);
}
const RAN = "## 已经跑过的";

test("the last check runs once per commit, and the reviewer is told not to run it again", () => {
  setup(`echo 全绿; echo x >> '${rig.root}/count'`);
  expect(rig.hcCalls()).toContain(`check r A --repo '${rig.repo}'`);
  const sha = commit();
  const first = check();
  expect(first.err).toBe("");
  expect(first.code).toBe(0);
  expect(check().out).toContain("不重跑");
  expect(count()).toBe("1");
  const told = review(sha);
  expect(told).toContain(RAN);
  const log = told.match(/过了，不用重跑：.*输出在 (\S+?\.log)/)?.[1] ?? "";
  expect(rig.sh(["cat", log]).out).toBe("全绿\n");
});

test("changes that are not committed are not checked", () => {
  setup(`echo x >> '${rig.root}/count'`);
  commit();
  rig.sh(["sh", "-c", "echo y >> a.txt"], dir());
  const r = check();
  expect(r.code).toBe(1);
  expect(r.err).toContain("a.txt");
  expect(count()).toBe("0");
});

test("a check that went red before it went green is shown to the reviewer", () => {
  setup(`echo x >> '${rig.root}/count'; [ $(wc -l < '${rig.root}/count') -gt 1 ] || { echo 超时了; exit 1; }`);
  const sha = commit();
  const red = check();
  expect(red.code).toBe(1);
  expect(red.err).toContain("超时了");
  expect(red.err).toContain("只单独重跑");
  expect(check().out).toContain("1 次没过");
  const told = review(sha);
  expect(told).toContain("过了，不用重跑");
  const log = told.match(/1 次没过，输出在 (\S+?\.log)/)?.[1] ?? "";
  expect(rig.sh(["cat", log]).out).toContain("超时了");
});

test("a check that never went green is not passed off as one that did", () => {
  setup("false");
  const sha = commit();
  check();
  const told = review(sha);
  expect(told).toContain("没过（跑了 1 次）");
  expect(told).not.toContain("过了，不用重跑");
});

test("a new commit has to be checked again", () => {
  setup("true");
  commit();
  expect(check().code).toBe(0);
  const told = review(commit());
  expect(told).not.toContain(RAN);
  expect(told).toContain("VERIFY      true");
});

test("a command that leaves something behind does not count", () => {
  setup("echo x > left.txt");
  const sha = commit();
  const r = check();
  expect(r.code).toBe(1);
  expect(r.err).toContain("left.txt");
  rig.sh(["rm", "left.txt"], dir());
  expect(review(sha)).not.toContain(RAN);
});

test("nothing is run in the directory while somebody reviews in it", () => {
  setup(`echo x >> '${rig.root}/count'`);
  review(commit());
  expect(check().err).toContain("里评审");
  expect(count()).toBe("0");
});

test("a worker without a directory of its own checks by hand", () => {
  rig.put(".orch.toml", '[implementer]\nskills = []\nworktree = "none"\n[reviewer]\nskills = []\n[explorer]\nskills = []\n');
  setup("true");
  expect(rig.hcCalls()).not.toContain("check r A");
  const r = rig.orch("check", "r", "A");
  expect(r.code).toBe(1);
  expect(r.err).toContain("evidence");
});

test("a test that comes and goes is handed over to be dealt with now, not at the end", () => {
  setup("true");
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", head_sha: commit(), followups: ["偶发：能打开菜单，3 次红 1 次", "改名"] }));
  const r = rig.orch("wait", "r", "--timeout", "20").out;
  expect(r).toMatch(/测试时红时绿.*偶发：能打开菜单/);
  expect(r).toMatch(/抄进 followups\.md.*改名/);
});

test("a fix is checked the same way", () => {
  setup("true");
  const sha = commit();
  review(sha);
  rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "live-verified", head_sha: sha, findings: [{ file: "a.txt", line: 1, severity: "major", summary: "没变灰", evidence: "x" }], coverage: [{ n: 1, status: "fail", evidence: "看过" }] }));
  rig.orch("result", "r", "A", "reviewer");
  expect(rig.orch("fix", "r", "A").err).toBe("");
  expect(rig.store("briefs/A-fix1.md")).toContain(`check r A --repo '${rig.repo}'`);
});
