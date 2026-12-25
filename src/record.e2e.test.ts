import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, ORCH, type Rig } from "./testkit";

// 状态和账本由 orch 记：走一遍真实的命令，看 units.tsv 和 ledger.tsv 变成什么样。

// 每一步都真的起一个 orch 进程，比单元测试慢
setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;

beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const task = (id: string, deps: string, role = "implementer") => `[[tasks]]\nid = "${id}"\ntitle = "任务${id}"\nrole = "${role}"\ndeps = [${deps}]\nfiles = ["src/${id}/"]\nverify = "true"\n`;
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A", "")}${task("B", '"A"')}${task("X", "", "explorer")}`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
});
afterEach(() => rig.dispose());

const ok = (r: { code: number | null; out: string; err: string }) => {
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.out;
};
const state = (id = "A") => rig.unit(id)?.state;

function build(): void {
  ok(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--title", "登录"));
}
/** 实现者在自己的 worktree 里提交，并交结果；返回提交号 */
function commit(n: number): string {
  const dir = `${rig.root}/repo-A`;
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", `v${n}`], dir);
  const sha = rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", branch: "orch/r/A", head_sha: sha, evidence: [`v${n}`] }));
  return sha;
}
function review(sha: string): void {
  ok(rig.orch("spawn", "r", "A", "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF));
}
function verdict(n: number, sha: string, over: Record<string, unknown> = {}): void {
  rig.put(`.orch/r/results/A-reviewer-${n}.json`, JSON.stringify({
    task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }], ...over,
  }));
}
const major = { findings: [{ file: "a.ts", line: 1, severity: "major", summary: "没处理空值", evidence: "x" }] };

test("a task goes from ready to landed without anyone editing units.tsv or ledger.tsv", () => {
  expect(state()).toBe("ready");
  build();
  expect(rig.unit("A")).toMatchObject({ state: "running", branch: "orch/r/A", worktree: `${rig.root}/repo-A`, terminal: "t91", attempts: "0", brief: "briefs/A-1.md" });

  const v1 = commit(1);
  ok(rig.orch("result", "r", "A", "implementer"));
  expect(state()).toBe("running");
  review(v1);
  // 行里记的还是实现者，不被评审者盖掉
  expect(rig.unit("A")).toMatchObject({ state: "review", terminal: "t91", worktree: `${rig.root}/repo-A` });

  verdict(1, v1, major);
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(state()).toBe("fixing");
  expect(rig.herdrCalls()).toContain("修复 #1");

  const v2 = commit(2);
  ok(rig.orch("result", "r", "A", "implementer"));
  expect(rig.store("results/history/A-implementer-1.1.json")).toContain("v1");
  expect(rig.store("results/history/A-implementer-1.2.json")).toContain("v2");

  review(v2);
  verdict(2, v2);
  const out = ok(rig.orch("result", "r", "A", "reviewer"));
  expect(out).toContain("verified");
  expect(state()).toBe("verified");
  expect(rig.herdrCalls()).toContain("✓");

  expect(rig.ledger()).toEqual([
    { task: "A", branch: "orch/r/A", head_sha: v1, verdict: "unit-test-verified", conclusion: "fix", by: "t92", evidence: "results/A-reviewer-1.json" },
    { task: "A", branch: "orch/r/A", head_sha: v2, verdict: "unit-test-verified", conclusion: "pass", by: "t93", evidence: "results/A-reviewer-2.json" },
  ]);
  expect(ok(rig.orch("ready", "r"))).toMatch(/可以起[\s\S]*B/);

  ok(rig.orch("mark", "r", "A", "landed"));
  expect(state()).toBe("landed");
  // 再读一遍同一份结果：不重复记账，也不把 landed 改回去
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(rig.ledger()).toHaveLength(2);
  expect(state()).toBe("landed");
});

test("a type-check-only pass waits for the coordinator, who has to say why", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha, { verdict: "type-check-only" });
  const out = ok(rig.orch("result", "r", "A", "reviewer"));
  expect(out).not.toContain("结论：通过");
  expect(out).toContain("orch accept r A");
  expect(state()).toBe("review");

  expect(rig.orch("accept", "r", "A").code).toBe(64);
  ok(rig.orch("accept", "r", "A", "--reason", "只改了类型"));
  expect(state()).toBe("verified");
  expect(rig.ledger().at(-1)).toMatchObject({ head_sha: sha, verdict: "type-check-only", conclusion: "accepted", by: "coordinator", evidence: "只改了类型" });
});

test("a review of an older commit neither passes nor can be accepted", () => {
  build();
  const sha = commit(1);
  review(sha);
  commit(2);
  verdict(1, sha);
  const out = ok(rig.orch("result", "r", "A", "reviewer"));
  expect(out).toContain("新提交");
  expect(out).not.toContain("结论：通过");
  expect(state()).toBe("review");
  expect(rig.ledger().at(-1)?.conclusion).toBe("stale");
  const r = rig.orch("accept", "r", "A", "--reason", "x");
  expect(r.code).toBe(1);
  expect(r.err).toContain("新提交");
});

test("a reviewer that touched its directory passes nothing, the coordinator may still accept", () => {
  build();
  const sha = commit(1);
  review(sha);
  rig.sh(["touch", `${rig.root}/repo-A/stray`]);
  verdict(1, sha);
  expect(rig.orch("result", "r", "A", "reviewer").code).toBe(4);
  expect(state()).toBe("review");
  expect(rig.ledger().at(-1)?.conclusion).toBe("tainted");
  ok(rig.orch("accept", "r", "A", "--reason", "是我放的文件"));
  expect(state()).toBe("verified");
});

test("moves that make no sense are refused and change nothing", () => {
  expect(rig.orch("mark", "r", "A", "landed").code).toBe(1);
  expect(rig.orch("mark", "r", "A", "verified").code).toBe(64);
  expect(rig.orch("mark", "r", "nope", "failed").code).toBe(1);
  build();
  commit(1);
  const r = rig.orch("accept", "r", "A", "--reason", "看着没问题");
  expect(r.code).toBe(1);
  expect(r.err).toContain("评审");
  expect(state()).toBe("running");
  ok(rig.orch("mark", "r", "A", "failed"));
  expect(state()).toBe("failed");
});

test("research has no review: the coordinator accepts it", () => {
  ok(rig.orch("spawn", "r", "X", "explorer", "--brief", BRIEF, "--title", "调研"));
  expect(state("X")).toBe("running");
  rig.put(".orch/r/results/X-explorer-1.json", JSON.stringify({ task: "X", role: "explorer", outcome: "succeeded" }));
  expect(ok(rig.orch("result", "r", "X", "explorer"))).toContain("orch accept r X");
  ok(rig.orch("accept", "r", "X", "--reason", "抽查了出处"));
  expect(state("X")).toBe("verified");
});

test("research cannot be accepted before it has delivered, nor once someone changed code for it", () => {
  ok(rig.orch("spawn", "r", "X", "explorer", "--brief", BRIEF, "--title", "调研"));
  expect(rig.orch("accept", "r", "X", "--reason", "x").code).toBe(1);
  rig.put(".orch/r/results/X-explorer-1.json", JSON.stringify({ task: "X", role: "explorer", outcome: "succeeded" }));
  ok(rig.orch("result", "r", "X", "explorer"));
  ok(rig.orch("spawn", "r", "X", "implementer", "--brief", BRIEF));
  expect(rig.orch("accept", "r", "X", "--reason", "x").err).toContain("评审");
});

test("a helper that only reads leaves the task's row alone", () => {
  build();
  const sha = commit(1);
  review(sha);
  const row = rig.unit("A");
  ok(rig.orch("spawn", "r", "A", "explorer", "--brief", BRIEF));
  expect(rig.unit("A")).toEqual(row!);
  commit(2);
  verdict(1, sha);
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(state()).toBe("review");
});

test("a pass read after the work was handed out again does not verify the task", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha);
  // 评审者还在的时候不让人进它正在看的目录；它退出了才行
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--retry").err).toContain("里评审");
  rig.stub("hc", `case "$2 $3" in "--json t92") [ "$1" = get ] && exit 3 ;; esac\n${rig.liveHc()}`);
  ok(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--retry"));
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(state()).toBe("running");
  expect(rig.orch("accept", "r", "A", "--reason", "x").code).toBe(1);
});

test("a branch that cannot be found is not taken as unchanged", () => {
  build();
  const sha = commit(1);
  review(sha);
  rig.put(".orch/r/units.tsv", rig.store("units.tsv").replace("orch/r/A", "gone"));
  verdict(1, sha);
  expect(ok(rig.orch("result", "r", "A", "reviewer"))).toContain("orch accept r A");
  expect(state()).toBe("review");
  expect(rig.ledger().at(-1)?.conclusion).toBe("unchecked");
});

test("a verified task goes back to fixing when the coordinator or the reviewer changes the verdict", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha);
  ok(rig.orch("result", "r", "A", "reviewer"));
  ok(rig.orch("mark", "r", "A", "fixing"));
  expect(state()).toBe("fixing");
  ok(rig.orch("accept", "r", "A", "--reason", "又看了一遍，不用修"));
  expect(state()).toBe("verified");
  verdict(1, sha, major);
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(state()).toBe("fixing");
});

test("reading a counted review again after its worktree is gone adds nothing", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha);
  ok(rig.orch("result", "r", "A", "reviewer"));
  rig.sh(["rm", "-rf", `${rig.root}/repo-A`]);
  rig.orch("result", "r", "A", "reviewer");
  expect(rig.ledger().map((l) => l.conclusion)).toEqual(["pass"]);
});

test("reviewing the same commit again after a blocked review is not a fix loop", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha, { verdict: "verifier-blocked" });
  ok(rig.orch("result", "r", "A", "reviewer"));
  review(sha);
  verdict(2, sha, major);
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(state()).toBe("fixing");
});

test("a worker that could not be written down is stopped, not left running unseen", () => {
  rig.stub("hc", `${rig.liveHc()}
if [ "$1" = run ]; then rm -f .orch/r/units.tsv; mkdir .orch/r/units.tsv; fi`);
  const r = rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--title", "登录");
  expect(r.code).not.toBe(0);
  expect(rig.hcCalls()).toContain("kill t91");
  expect(JSON.parse(rig.store("run.json")).tasks.A).toBeUndefined();
});

test("a helper's research does not suggest accepting a task that still needs fixing", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha, major);
  ok(rig.orch("result", "r", "A", "reviewer"));
  ok(rig.orch("spawn", "r", "A", "explorer", "--brief", BRIEF));
  rig.put(".orch/r/results/A-explorer-1.json", JSON.stringify({ task: "A", role: "explorer", outcome: "succeeded" }));
  expect(ok(rig.orch("result", "r", "A", "explorer"))).not.toContain("orch accept");
  expect(state()).toBe("fixing");
});

test("a reviewer that cleans up after itself is still not trusted", () => {
  build();
  const sha = commit(1);
  review(sha);
  const stray = `${rig.root}/repo-A/stray`;
  rig.sh(["touch", stray]);
  verdict(1, sha);
  expect(rig.orch("result", "r", "A", "reviewer").code).toBe(4);
  rig.sh(["rm", stray]);
  const again = ok(rig.orch("result", "r", "A", "reviewer"));
  expect(again).not.toContain("结论：通过");
  expect(state()).toBe("review");
  expect(rig.ledger()).toHaveLength(1);
});

test("a directory that could not be read for a moment does not spoil the review", () => {
  build();
  const sha = commit(1);
  review(sha);
  const dir = `${rig.root}/repo-A`;
  rig.sh(["mv", dir, `${dir}.away`]);
  verdict(1, sha);
  expect(rig.orch("result", "r", "A", "reviewer").code).toBe(4);
  expect(state()).toBe("review");
  rig.sh(["mv", `${dir}.away`, dir]);
  ok(rig.orch("result", "r", "A", "reviewer"));
  expect(state()).toBe("verified");
});

test("asking for the same fix on a commit nobody touched is a loop", () => {
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha, major);
  ok(rig.orch("result", "r", "A", "reviewer"));
  review(sha);
  verdict(2, sha, major);
  expect(rig.orch("result", "r", "A", "reviewer").code).toBe(6);
});

test("a custom reviewer moves the task the same way", () => {
  rig.put(".orch.toml", '[implementer]\nskills = []\n[security]\nrules = "reviewer"\nworktree = "detached"\nread_only = true\n');
  build();
  const sha = commit(1);
  ok(rig.orch("spawn", "r", "A", "security", "--brief", BRIEF, "--sha", sha));
  expect(state()).toBe("review");
  rig.put(".orch/r/results/A-security-1.json", JSON.stringify({ task: "A", role: "security", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [] }));
  ok(rig.orch("result", "r", "A", "security"));
  expect(state()).toBe("verified");
});

test("only a retry counts as an attempt", () => {
  build();
  expect(rig.unit("A")?.attempts).toBe("0");
  ok(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--retry"));
  expect(rig.unit("A")?.attempts).toBe("1");
});

test("a brief may point at a result that exists, not at one the worker would have to write", () => {
  build();
  const sha = commit(1);
  const spawn = (brief: string) => rig.orch("spawn", "r", "A", "reviewer", "--brief", brief, "--sha", sha, "--task-brief", BRIEF);
  rig.put(".orch/r/briefs/bad.md", "GOAL x\n写到 results/A-mine.json\n");
  expect(spawn(".orch/r/briefs/bad.md").code).toBe(1);
  rig.put(".orch/r/briefs/good.md", `GOAL x\nCONTEXT 实现者的结果 ${rig.repo}/.orch/r/results/A-implementer-1.json\n`);
  ok(spawn(".orch/r/briefs/good.md"));
});

test("what another command writes while spawn waits for the worker is kept", () => {
  rig.stub("hc", `${rig.liveHc()}
if [ "$1" = get ]; then '${ORCH}' mode r plan >/dev/null; fi`);
  build();
  expect(JSON.parse(rig.store("run.json")).mode).toBe("plan");
  expect(JSON.parse(rig.store("run.json")).tasks.A.workers[0].delivered).toBe(true);
});

test("commands running at the same time do not lose each other's changes", async () => {
  const codes = await Promise.all(["A", "B", "X"].map((id) => rig.orchAsync("mark", "r", id, "abandoned")));
  expect(codes).toEqual([0, 0, 0]);
  expect(rig.units().map((u) => u.state)).toEqual(["abandoned", "abandoned", "abandoned"]);
});

test("a ledger from before this change stays in the coordinator's hands", () => {
  rig.editRun(({ tracked: _, ...s }) => s);
  const before = [rig.store("units.tsv"), rig.store("ledger.tsv")];
  build();
  const sha = commit(1);
  review(sha);
  verdict(1, sha);
  expect(ok(rig.orch("result", "r", "A", "reviewer"))).toContain("orch stage r A done");
  expect([rig.store("units.tsv"), rig.store("ledger.tsv")]).toEqual(before);
  expect(rig.orch("accept", "r", "A", "--reason", "x").code).toBe(1);
});
