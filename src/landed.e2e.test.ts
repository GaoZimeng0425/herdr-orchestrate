import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { makeRig, type Rig } from "./testkit";

// 先整体验证、再落地：验过的那个提交一次合进主线；没评成的重起；命令有时限。

setDefaultTimeout(90_000);

const BRIEF = ".orch/r/briefs/x.md";
const GOALS = '[[acceptance]]\nid = "G1"\ntext = "登录后能看到自己的名字"\ntasks = ["A"]\n';
let rig: Rig;
beforeEach(() => { rig = makeRig(); });
afterEach(() => rig.dispose());

function setup(verify: string, mode = "bypass"): void {
  expect(rig.orch("init", "r", "--mode", mode, "--design", "light").code).toBe(0);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  rig.put(".orch/r/plan.toml", `goal = "g"\n${GOALS}${["A", "B"].map((id) => `[[tasks]]\nid = "${id}"\ntitle = "t"\nrole = "implementer"\ndeps = []\nfiles = ["${id}/"]\nverify = ${JSON.stringify(verify)}\n`).join("")}`);
  expect(rig.plan().err).toBe("");
}
function finish(id: string): void {
  const dir = `${rig.root}/repo-${id}`;
  expect(rig.orch("spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t").err).toBe("");
  rig.sh(["sh", "-c", `echo ${id} > ${id}.txt; git add -A; git commit -q -m v`], dir);
  const sha = rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
  rig.orch("spawn", "r", id, "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
  verdict(id, 1, sha);
  expect(rig.unit(id)?.state).toBe("verified");
}
function verdict(id: string, n: number, sha: string, depth = "live-verified") {
  rig.put(`.orch/r/results/${id}-reviewer-${n}.json`, JSON.stringify({ task: id, role: "reviewer", outcome: "succeeded", verdict: depth, head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "走了一遍" }] }));
  return rig.orch("result", "r", id, "reviewer");
}
const verify = () => rig.orch("verify", "r");
const finalSha = () => rig.sh(["git", "rev-parse", "orch/r/final"]).out.trim();
const reviewers = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("run") && l.includes("orch.task=final")).length;

function verified(mode?: string): void {
  setup("true", mode);
  finish("A");
  finish("B");
  expect(verify().err).toBe("");
  expect(verdict("final", 1, finalSha()).err).toBe("");
}

test("what was verified goes into the main line as it is, and is not asked for again", () => {
  verified();
  expect(rig.orch("ready", "r").out).toContain("下一步落地");
  expect(rig.sh(["git", "merge", "-q", "--ff-only", "orch/r/final"]).code).toBe(0);
  for (const id of ["A", "B"]) expect(rig.orch("mark", "r", id, "landed").code).toBe(0);
  const after = rig.orch("ready", "r").out;
  expect(after).toContain("整体验证通过了");
  expect(after).not.toContain("orch verify");
  expect(after).not.toContain("下一步落地");
  // 别人后来往主线上加的，不是这轮的
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  expect(rig.orch("ready", "r").out).not.toContain("orch verify");
  expect(verify().out).toContain("不用再验");
  expect(reviewers()).toBe(1);
});

test("a squashed landing is recognised by its content", () => {
  verified();
  rig.sh(["sh", "-c", "git merge -q --squash orch/r/final && git commit -q -m squashed"]);
  for (const id of ["A", "B"]) rig.orch("mark", "r", id, "landed");
  expect(rig.orch("ready", "r").out).not.toContain("orch verify");
});

test("the main line moving before it is landed asks for another check", () => {
  verified();
  rig.sh(["sh", "-c", "echo m > m.txt && git add m.txt && git commit -q -m m"]);
  expect(rig.sh(["git", "merge", "--ff-only", "orch/r/final"]).code).not.toBe(0);
  const out = rig.orch("ready", "r").out;
  expect(out).toContain("orch verify r");
  expect(out).not.toContain("下一步落地");
});

test("when the user lands it, orch does not suggest to", () => {
  verified("auto");
  expect(rig.orch("ready", "r").out).not.toContain("下一步落地");
});

test("a check that gave no verdict is started again", () => {
  setup("true");
  finish("A");
  finish("B");
  verify();
  expect(reviewers()).toBe(1);
  // 验证被环境挡住了
  verdict("final", 1, finalSha(), "verifier-blocked");
  expect(verify().err).toBe("");
  expect(reviewers()).toBe(2);
  // 没交结果就退出了
  rig.stub("hc", `if [ "$1" = get ]; then echo gone >&2; exit 3; fi\n${rig.liveHc()}`);
  verify();
  expect(reviewers()).toBe(3);
});

test("one that cannot be reached is not started twice", () => {
  setup("true");
  finish("A");
  finish("B");
  verify();
  rig.stub("hc", `if [ "$1" = get ]; then echo offline >&2; exit 1; fi\n${rig.liveHc()}`);
  expect(verify().out).toContain("已经起过");
  expect(reviewers()).toBe(1);
});

test("a check that hangs is stopped with everything it started", () => {
  setup(`true; (sleep 300 & echo $! > '/dev/fd/3'; wait) 3> pid.txt`);
  rig.put(".orch.toml", "[defaults]\nverify_minutes = 1\n[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n");
  finish("A");
  finish("B");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("[VERIFY_TIMED_OUT] 跑了 1 分钟没跑完");
  const pid = `${rig.root}/repo-final-r/pid.txt`;
  expect(existsSync(pid)).toBe(true);
  expect(rig.sh(["kill", "-0", readFileSync(pid, "utf8").trim()]).code).not.toBe(0);
  expect(reviewers()).toBe(0);
}, 200_000);
