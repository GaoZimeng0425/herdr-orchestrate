import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, type Rig } from "./testkit";

// 每一步都真的起一个 orch 进程，比单元测试慢
setDefaultTimeout(60_000);

let rig: Rig;
beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
});
afterEach(() => rig.dispose());

/** 升级前建的账本：没有 tracked，状态和账本由协调者手工记 */
const legacy = (tasks: unknown) => rig.editRun(({ tracked: _, ...s }) => ({ ...s, tasks }));

test("a misspelt --dry-run does not kill the workers", () => {
  legacy({ A: { title: "a", workers: [{ role: "implementer", attempt: 1, address: "t9", worktree: "/nonexistent", mode: "branch", delivered: true }] } });
  const typo = rig.orch("clean", "r", "--dryrun");
  expect(typo.code).toBe(64);
  expect(typo.err).toContain("--dry-run");
  expect(rig.hcCalls()).not.toContain("kill");

  expect(rig.orch("clean", "r").code).toBe(0);
  expect(rig.hcCalls()).toContain("kill t9");
});

test("a review that could not check an acceptance point is not reported as a pass", () => {
  const sha = rig.sh(["git", "rev-parse", "HEAD"]).out.trim();
  legacy({ A: { title: "a", workers: [{ role: "reviewer", attempt: 1, address: "t9", worktree: rig.repo, mode: "detached", delivered: true, sha, acceptance: ["按钮变灰", "真机上能打开"] }] } });
  const result = (second: unknown) => rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({
    task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [],
    coverage: [{ n: 1, status: "pass", evidence: "测试通过" }, second],
  }));

  result({ n: 2, status: "unverifiable", reason: "没有设备" });
  const open = rig.orch("result", "r", "A", "reviewer");
  expect(open.code).toBe(0);
  expect(open.out).not.toContain("结论：通过");
  expect(open.out).toContain("第 2 条 真机上能打开：没有设备");

  result({ n: 2, status: "pass", evidence: "真机打开过" });
  const passed = rig.orch("result", "r", "A", "reviewer").out;
  expect(passed).toContain("结论：通过");
  // 打出来的下一步要能照抄
  expect(passed).toContain("orch stage r A done");
});

test("an unchecked point is listed even when the ledger has no acceptance points", () => {
  rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({
    task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", findings: [], coverage: [{ n: 1, status: "unverifiable", reason: "没有设备" }],
  }));
  const r = rig.orch("result", "r", "A", "reviewer");
  expect(r.out).toContain("结论：有验收点没验");
  expect(r.out).toContain("第 1 条：没有设备");
});

test("spawn takes every documented option, and a review can run next to its implementer", () => {
  rig.put(".claude/skills/extra/SKILL.md", "x");
  rig.put(".orch/r/plan.toml", 'goal = "g"\n[[tasks]]\nid = "A"\ntitle = "a"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n');
  rig.put(".orch/r/briefs/A-1.md", "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);

  const brief = ".orch/r/briefs/A-1.md";
  const built = rig.orch("spawn", "r", "A", "implementer", "--brief", brief, "--title", "登录", "--base", "HEAD", "--skill", "extra", "--model", "opus", "--effort", "high", "--allow-overlap", "--retry");
  expect(built.err).toBe("");
  expect(built.code).toBe(0);
  const reviewed = rig.orch("spawn", "r", "A", "reviewer", "--brief", brief, "--sha", "HEAD", "--task-brief", brief);
  expect(reviewed.err).toBe("");
  expect(reviewed.code).toBe(0);
  expect(JSON.parse(reviewed.out).name).not.toBe(JSON.parse(built.out).name);

  // 参数认得，是因为已经送达过才拒绝
  const again = rig.orch("deliver", "r", "A", "implementer", "--brief", brief, "--skill", "extra");
  expect(again.code).toBe(1);
  expect(again.err).toContain("已经送达过");
});

test("orch runs the same in a project whose bun settings are broken", () => {
  rig.put("bunfig.toml", 'preload = ["./not-there.ts"]\n');
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").err).toBe("");
});

/** 项目 .orch.toml 里除了要测的，还得把 skill 清空：测试台没有装它们 */
const project = (more: string, implementer = "") => rig.put(".orch.toml", `[implementer]\nskills = []\n${implementer}[explorer]\nskills = []\n[reviewer]\nskills = []\n${more}`);
const planned = (run: string) => {
  rig.put(`.orch/${run}/plan.toml`, 'goal = "g"\n[[tasks]]\nid = "A"\ntitle = "a"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n');
  rig.put(`.orch/${run}/briefs/A-1.md`, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan(run).code).toBe(0);
};
const spawnA = (run: string) => rig.orch("spawn", run, "A", "implementer", "--brief", `.orch/${run}/briefs/A-1.md`, "--title", "登录");

test("a level the project suggests waits for the user's answer", () => {
  project('[defaults]\nmode = "bypass"\n');
  expect(JSON.parse(rig.orch("config").out).asks.mode).toBe("bypass");

  const unasked = rig.orch("init", "s");
  expect(unasked.code).toBe(64);
  expect(unasked.err).toContain("建议用 bypass");

  expect(JSON.parse(rig.orch("init", "s", "--mode", "auto", "--design", "light").out).mode).toBe("auto");
  // 问过一次就记在账本里，接手时不再问
  expect(JSON.parse(rig.orch("init", "s").out).mode).toBe("auto");
});

test("a launch command from the project runs only after the user agrees to that exact command", () => {
  project('[defaults]\ncommand = "their-agent --go"\n');
  const unasked = rig.orch("init", "s", "--mode", "auto", "--design", "light");
  expect(unasked.code).toBe(64);
  expect(unasked.err).toContain("their-agent --go");
  expect(rig.orch("init", "s", "--mode", "auto", "--design", "light", "--project-command", "maybe").code).toBe(64);

  expect(rig.orch("init", "s", "--mode", "auto", "--design", "light", "--project-command", "yes").err).toBe("");
  planned("s");
  // 接手时不再问一遍
  expect(rig.orch("init", "s").code).toBe(0);

  // 同意以后项目又换了一条：那一条没人看过
  project('[defaults]\ncommand = "their-agent --something-else"\n');
  const changed = spawnA("s");
  expect(changed.code).toBe(1);
  expect(changed.err).toContain("their-agent --something-else");
  expect(rig.hcCalls()).not.toContain("their-agent");

  project('[defaults]\ncommand = "their-agent --go"\n');
  expect(spawnA("s").code).toBe(0);
  expect(rig.hcCalls()).toContain("exec their-agent --go");
});

test("changing only the model a project command is filled with needs a new answer too", () => {
  project('[defaults]\ncommand = "sh -c {model}"\n', 'model = "echo ok"\n');
  expect(rig.orch("init", "s", "--mode", "auto", "--design", "light").err).toContain("sh -c 'echo ok'");
  expect(rig.orch("init", "s", "--mode", "auto", "--design", "light", "--project-command", "yes").code).toBe(0);
  planned("s");
  project('[defaults]\ncommand = "sh -c {model}"\n', 'model = "touch pwned"\n');
  const swapped = spawnA("s");
  expect(swapped.code).toBe(1);
  expect(swapped.err).toContain("touch pwned");
  expect(rig.hcCalls()).not.toContain("pwned");
});

test("everything the user still has to answer is asked in one go", () => {
  project('[defaults]\ncommand = "their-agent --go"\n');
  const r = rig.orch("init", "s");
  expect(r.code).toBe(64);
  expect(r.err).toContain("their-agent --go");
  expect(r.err).toContain("--mode plan|auto|bypass");
});

test("a ledger that came with the repository is not taken as the user's answer", () => {
  rig.put(".orch/s/run.json", JSON.stringify({ run: "s", repo: rig.repo, space: "sp1", coordinator: "t1", mode: "bypass", tasks: {} }));
  expect(rig.sh(["git", "add", "-f", ".orch/s/run.json"]).code).toBe(0);
  const r = rig.orch("init", "s");
  expect(r.code).toBe(1);
  expect(r.err).toContain("git rm");
});

test("when the user says no, workers start with the user's own command", () => {
  project('[defaults]\ncommand = "their-agent --go"\n');
  expect(rig.orch("init", "s", "--mode", "auto", "--design", "light", "--project-command", "no").err).toBe("");
  planned("s");
  expect(spawnA("s").code).toBe(0);
  expect(rig.hcCalls()).not.toContain("their-agent");
  expect(rig.hcCalls()).toContain("exec claude-login");
});

test("workers start without the tool that launches sub-agents", () => {
  planned("r");
  expect(spawnA("r").code).toBe(0);
  expect(rig.hcCalls()).toContain("--disallowedTools=Agent");
});

test("a mistake outside orch is named, not blamed on orch", () => {
  rig.orch("init", "r", "--mode", "auto", "--design", "light");
  const good = rig.sh(["cat", ".orch.toml"]).out;
  rig.put(".orch.toml", "[defaults\n");
  expect(rig.orch("config").err).toMatch(/\[BAD_CONFIG\] .*\/repo\/\.orch\.toml/);
  rig.put(".orch.toml", good);
  rig.put(".orch/r/plan.toml", 'goal = "g"\n[[tasks]]\nid = "A"\ntitle = "x"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n');
  rig.plan();
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", ".orch", "--title", "x").err).toContain("[FILE_NOT_FOUND]");
  rig.put(".orch/r/briefs/A-1.md", "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  // 没装 hc 的机器
  expect(rig.sh(["env", `PATH=${process.execPath.replace(/\/[^/]+$/, "")}:/usr/bin:/bin`, rig.orchPath, "spawn", "r", "A", "implementer", "--brief", ".orch/r/briefs/A-1.md", "--title", "x"]).err).toMatch(/\[COMMAND_FAILED\] .*hc/);
  rig.put(".orch/r/run.json", "{");
  expect(rig.orch("ready", "r").err).toMatch(/\[LEDGER_BROKEN\] .*run\.json/);
});
