import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { makeRig, type Rig } from "./testkit";

// 评审直接用实现者的目录：同一个提交、装好的东西都在，期间别人不能动手。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;
beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  rig.put(".orch/r/plan.toml", `goal = "g"\n[[acceptance]]\nid = "G1"\ntext = "能登录"\ntasks = ["A"]\n[[tasks]]\nid = "A"\ntitle = "登录"\nrole = "fixer"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n`);
  rig.put(".orch.toml", "[fixer]\nskills = []\n[implementer]\nskills = []\n[reviewer]\nskills = []\n");
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().err).toBe("");
  expect(rig.orch("spawn", "r", "A", "fixer", "--brief", BRIEF, "--title", "登录").err).toBe("");
});
afterEach(() => rig.dispose());

const dir = () => `${rig.root}/repo-A`;
const git = (...args: string[]) => rig.sh(["git", ...args], dir());
function commit(): string {
  rig.sh(["sh", "-c", "echo x >> code.txt && git add -A && git commit -q -m v"], dir());
  return git("rev-parse", "HEAD").out.trim();
}
const review = (sha: string) => rig.orch("spawn", "r", "A", "reviewer", "--sha", sha, "--task-brief", BRIEF, "--brief", BRIEF);
const workers = (task = "A") => JSON.parse(rig.store("run.json")).tasks[task].workers as { role: string; mode: string; worktree: string }[];
function pass(task: string, sha: string) {
  rig.put(`.orch/r/results/${task}-reviewer-1.json`, JSON.stringify({ task, role: "reviewer", outcome: "succeeded", verdict: "live-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "走了一遍" }] }));
  return rig.orch("result", "r", task, "reviewer");
}

test("the reviewer works where the change was made", () => {
  const sha = commit();
  expect(review(sha).err).toBe("");
  expect(workers().at(-1)).toMatchObject({ role: "reviewer", mode: "task", worktree: dir() });
  expect(existsSync(`${rig.root}/repo-A-reviewer`)).toBe(false);
  expect(pass("A", sha).err).toBe("");
  expect(rig.unit("A")?.state).toBe("verified");
});

test("work that was not committed, or another commit, is not reviewed", () => {
  const old = commit();
  const sha = commit();
  expect(review(old).err).toContain("不是要评的");
  rig.sh(["touch", "stray"], dir());
  expect(review(sha).err).toContain("没提交的改动");
  expect(rig.unit("A")?.state).toBe("running");
  rig.sh(["rm", "stray"], dir());
  expect(review(sha).err).toBe("");
});

test("nobody is sent in while the review is going on", () => {
  const sha = commit();
  review(sha);
  const tell = () => rig.orch("tell", "r", "A", "fixer", "--text", "再改一下");
  expect(tell().err).toContain("里评审");
  expect(rig.orch("spawn", "r", "A", "fixer", "--brief", BRIEF).err).toContain("里评审");
  // 评审者自己还能收到消息
  expect(rig.orch("tell", "r", "A", "reviewer", "--text", "先看 a").code).toBe(0);
  // 评审者已经退出了，就不拦
  rig.stub("hc", `case "$2 $3" in "--json t92") [ "$1" = get ] && exit 3 ;; esac\n${rig.liveHc()}`);
  expect(tell().err).toBe("");
});

test("a commit made meanwhile outdates the review, and reading it again later is not held against the reviewer", () => {
  const sha = commit();
  review(sha);
  commit();
  expect(pass("A", sha).out).toContain("看一眼是谁提交的");
  expect(rig.ledger().at(-1)?.conclusion).toBe("stale");
  const next = git("rev-parse", "HEAD").out.trim();
  review(next);
  rig.put(".orch/r/results/A-reviewer-2.json", JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "live-verified", head_sha: next, findings: [], coverage: [{ n: 1, status: "pass", evidence: "走了一遍" }] }));
  expect(rig.orch("result", "r", "A", "reviewer").err).toBe("");
  rig.sh(["touch", "later"], dir());
  expect(rig.orch("result", "r", "A", "reviewer").code).toBe(0);
});

test("without that directory the reviewer gets its own", () => {
  const sha = commit();
  rig.sh(["git", "worktree", "remove", "--force", dir()]);
  expect(review(sha).err).toBe("");
  expect(workers().at(-1)).toMatchObject({ mode: "detached", worktree: `${rig.root}/repo-A-reviewer` });
});

test("the whole is reviewed where it was put together, and cleaning up removes each directory once", () => {
  const sha = commit();
  review(sha);
  pass("A", sha);
  expect(rig.orch("verify", "r").err).toBe("");
  const whole = `${rig.root}/repo-final-r`;
  expect(workers("final").at(-1)).toMatchObject({ mode: "task", worktree: whole });
  expect(pass("final", rig.sh(["git", "rev-parse", "orch/r/final"]).out.trim()).err).toBe("");
  expect(rig.orch("verify", "r").out).toContain("整体验证通过");
  const r = rig.orch("clean", "r");
  expect(r.err).toBe("");
  expect((JSON.parse(r.out) as { removed: string[] }).removed.toSorted()).toEqual([dir(), whole].toSorted());
  expect(existsSync(rig.repo)).toBe(true);
});

test("no review starts on a directory somebody is still working in", () => {
  const sha = commit();
  const working = (address: string) => rig.stub("hc", `[ "$1 $3" = "get ${address}" ] && { echo '{"state":"live","status":{"state":"working"}}'; exit 0; }\n${rig.liveHc()}`);
  working("t91");
  expect(review(sha).err).toContain("还在里面干活");
  expect(workers()).toHaveLength(1);
  // 交了结果、还在发最后那条消息的，不用等它停下来
  rig.put(".orch/r/results/A-fixer-1.json", JSON.stringify({ task: "A", role: "fixer", outcome: "succeeded", head_sha: sha }));
  expect(review(sha).err).toBe("");
});

test("two reviewers are not put in one directory", () => {
  const sha = commit();
  expect(review(sha).err).toBe("");
  expect(review(sha).err).toContain("里评审");
  expect(workers()).toHaveLength(2);
});
