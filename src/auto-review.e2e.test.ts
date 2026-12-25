import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, type Rig } from "./testkit";

// orch wait 收到实现者合格的结果，自己起评审；说不准的不起，把原因带给协调者。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;

function setup(mode: string): void {
  expect(rig.orch("init", "r", "--mode", mode, "--design", "light").code).toBe(0);
  rig.put(".orch/r/plan.toml", `goal = "g"\n[[tasks]]\nid = "A"\ntitle = "登录"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = "bun test src/login"\n`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--title", "登录").code).toBe(0);
}
beforeEach(() => {
  rig = makeRig();
  hc();
});
afterEach(() => rig.dispose());

/** 能起终端，也能等：等一秒就到点 */
function hc(before = ""): void {
  rig.stub("hc", `if [ "$1" = wait ]; then sleep 1; echo '{"reason":"timeout"}'; exit 0; fi\n${before}\n${rig.liveHc()}`);
}
const dir = () => `${rig.root}/repo-A`;
function commit(): string {
  rig.sh(["sh", "-c", "echo x >> code.txt && git add -A && git commit -q -m v"], dir());
  return rig.sh(["git", "rev-parse", "HEAD"], dir()).out.trim();
}
const handIn = (sha: string, extra = {}) => rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", branch: "orch/r/A", head_sha: sha, questions: [], deviations: [], ...extra }));
const verdict = (n: number, sha: string, findings: object[]) => rig.put(`.orch/r/results/A-reviewer-${n}.json`, JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings, coverage: [{ n: 1, status: "pass", evidence: "看过" }] }));
const wait = () => rig.orch("wait", "r", "--timeout", "1");
const reviewers = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("run") && l.includes("orch.role=reviewer")).length;

test("finished work goes to review without the coordinator", () => {
  setup("auto");
  const sha = commit();
  handIn(sha, { deviations: ["用了 a"] });
  const r = wait();
  expect(r.err).toBe("");
  expect(r.out).toContain("自动起了评审");
  expect(r.out).toContain("1 件事");
  expect(r.out).not.toContain("要处理：");
  expect(reviewers()).toBe(1);
  expect(rig.unit("A")?.state).toBe("review");
  // 评审者拿到：评哪个提交、验收点、验证命令、实现者的自述在哪
  for (const part of [sha, "1. 按钮变灰", "bun test src/login", "results/A-implementer-1.json", "/.orch/r/briefs/A-1.md。它的 VERIFY 栏"]) expect(rig.hcCalls()).toContain(part);
  // 实现者的结果算读过了，评审也不会再起一个
  expect(wait().out).not.toContain("orch result r A implementer");
  expect(reviewers()).toBe(1);
});

test("what was skipped or left for later is told to the coordinator", () => {
  setup("auto");
  handIn(commit(), { skipped: ["真机没跑：没有设备"], followups: ["登出也有同样的问题", { file: "a.ts", what: "重复" }] });
  const { out } = wait();
  expect(out).toContain("跳过了：真机没跑：没有设备");
  expect(out).toContain("后续建议（范围外，抄进 followups.md）：登出也有同样的问题");
  expect(out).toContain('{"file":"a.ts","what":"重复"}');
  expect(rig.hcCalls()).toContain("skipped 里跳过的");
});

test("work handed in while another review is starting is reviewed as well", () => {
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const task = (id: string) => `[[tasks]]\nid = "${id}"\ntitle = "t"\nrole = "implementer"\ndeps = []\nfiles = ["${id}/"]\nverify = "true"\n`;
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A")}${task("B")}`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  rig.plan();
  for (const id of ["A", "B"]) rig.orch("spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t");
  handIn(commit());
  const other = `${rig.root}/repo-B`;
  rig.sh(["sh", "-c", "echo y > b.txt && git add -A && git commit -q -m b"], other);
  const b = rig.sh(["git", "rev-parse", "HEAD"], other).out.trim();
  // A 的评审者正在起的时候，B 交了结果
  hc(`if [ "$1" = run ]; then printf '{"task":"B","role":"implementer","outcome":"succeeded","head_sha":"${b}"}' > '${rig.repo}/.orch/r/results/B-implementer-1.json'; fi`);
  const r = wait();
  expect(r.out).not.toContain("要处理：");
  expect(reviewers()).toBe(2);
  expect(rig.unit("B")?.state).toBe("review");
});

test("the fix is the coordinator's call, the review after it is not", () => {
  setup("bypass");
  const first = commit();
  handIn(first);
  wait();
  verdict(1, first, [{ file: "a.ts", line: 1, severity: "major", summary: "没变灰", evidence: "x" }]);
  const back = wait();
  expect(back.out).toContain("orch result r A reviewer");
  expect(rig.hcCalls()).not.toContain("A 修复:");
  rig.orch("result", "r", "A", "reviewer");
  expect(rig.orch("fix", "r", "A").err).toBe("");
  const second = commit();
  handIn(second);
  expect(wait().out).toContain("评审 #2");
  // 复审知道上一轮评到哪、查出了什么
  expect(rig.hcCalls()).toContain(`git diff ${first} ${second}`);
  expect(rig.hcCalls()).toContain("results/A-reviewer-1.json");
});

test("an implementer whose work is picked up by itself is told not to announce it", () => {
  setup("auto");
  expect(rig.hcCalls()).toContain("成功了不用发消息");
  const sha = commit();
  handIn(sha);
  wait();
  // 评审者照常发：它的结果要协调者处理
  expect(rig.hcCalls().split("成功了不用发消息：").length - 1).toBe(1);
  verdict(1, sha, [{ file: "a.ts", line: 1, severity: "major", summary: "没变灰", evidence: "x" }]);
  rig.orch("result", "r", "A", "reviewer");
  rig.orch("fix", "r", "A");
  expect(rig.store("briefs/A-fix1.md")).toContain("成功了不用发消息");
  expect(rig.store("briefs/A-fix1.md")).not.toContain("hc send");
});

test("at the plan level nothing starts by itself", () => {
  setup("plan");
  expect(rig.hcCalls()).not.toContain("成功了不用发消息：");
  handIn(commit());
  expect(wait().out).toContain("orch result r A implementer");
  expect(reviewers()).toBe(0);
});

test("whatever is not certain goes to the coordinator with the reason", () => {
  setup("auto");
  const base = rig.sh(["git", "rev-parse", "HEAD"], dir()).out.trim();
  const refused = (why: string) => {
    const r = wait();
    expect(r.out).toContain("要处理：");
    expect(r.out).toContain("orch result r A implementer");
    expect(r.out).toContain(why);
    expect(reviewers()).toBe(0);
  };
  handIn(base);
  refused("没有新提交");
  const sha = commit();
  handIn(base, { evidence: ["1"] });
  refused("最新的是");
  handIn(sha, { questions: ["要不要改文案"] });
  refused("questions");
  rig.sh(["sh", "-c", "echo y > left.txt"], dir());
  handIn(sha);
  refused("没提交的改动");
  rig.sh(["rm", "left.txt"], dir());
  rig.put(".orch/r/standing.md", "STOP: 环境坏了\n1. 不 push\n");
  handIn(sha, { evidence: ["2"] });
  refused("STOP");
});

test("a review that would not start leaves the result unread and says why", () => {
  setup("auto");
  hc(`if [ "$1" = run ]; then echo 'no room' >&2; exit 1; fi`);
  handIn(commit());
  const r = wait();
  expect(r.out).toContain("要处理：");
  expect(r.out).toContain("no room");
  expect(rig.unit("A")?.state).toBe("running");
  // 不反复试，但一直列着
  expect(wait().out).toContain("orch result r A implementer");
  // 名额没有被没起成的占住
  hc();
  const sha = rig.sh(["git", "rev-parse", "HEAD"], dir()).out.trim();
  expect(rig.orch("spawn", "r", "A", "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF).err).toBe("");
});

test("a reviewer stuck on a dialog is reported as started, with how to hand it the task", () => {
  setup("auto");
  // 评审者（t92）一起来就停在对话框上
  hc(`if [ "$1" = get ] && [ "$3" = t92 ]; then echo '{"state":"live","status":{"state":"blocked"}}'; exit 0; fi`);
  handIn(commit());
  const r = wait();
  expect(r.out).toContain("orch deliver r A reviewer");
  expect(r.out).not.toContain("没有自动起评审");
  expect(r.out).not.toContain("orch result r A implementer");
  expect(rig.unit("A")?.state).toBe("review");
  expect(reviewers()).toBe(1);
});

test("a review that was started is mentioned even when the wait then breaks", () => {
  setup("auto");
  rig.stub("hc", `if [ "$1" = wait ]; then echo broken >&2; exit 1; fi\n${rig.liveHc()}`);
  handIn(commit());
  const r = rig.orch("wait", "r", "--timeout", "20");
  expect(r.code).toBe(1);
  expect(r.out).toContain("自动起了评审");
});

test("a brief for the next worker that drops acceptance points goes to the coordinator", () => {
  setup("auto");
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n- 文案不变\n");
  const first = commit();
  handIn(first);
  wait();
  verdict(1, first, [{ file: "a.ts", line: 1, severity: "major", summary: "没变灰", evidence: "x" }]);
  rig.put(".orch/r/results/A-reviewer-1.json", rig.store("results/A-reviewer-1.json").replace('"evidence":"看过"}]', '"evidence":"看过"},{"n":2,"status":"pass","evidence":"看过"}]'));
  expect(rig.orch("result", "r", "A", "reviewer").err).toBe("");
  rig.put(".orch/r/briefs/A-2.md", "GOAL 修好\nACCEPTANCE\n- 修好 x\n");
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", ".orch/r/briefs/A-2.md").err).toBe("");
  rig.put(".orch/r/results/A-implementer-2.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", head_sha: commit() }));
  expect(wait().out).toContain("验收点");
  expect(reviewers()).toBe(1);
});

test("work handed in after the task was verified is not reviewed by itself, and it says so", () => {
  setup("auto");
  const sha = commit();
  handIn(sha);
  wait();
  verdict(1, sha, []);
  // 它还没停下，所以没被关掉
  hc(`if [ "$1" = get ]; then echo '{"state":"live","status":{"state":"working"}}'; exit 0; fi`);
  rig.orch("result", "r", "A", "reviewer");
  rig.orch("tell", "r", "A", "implementer", "--text", "rebase");
  handIn(commit());
  expect(wait().out).toContain("已经是 verified");
  expect(reviewers()).toBe(1);
});

test("a review brief the coordinator wrote beforehand is used", () => {
  setup("auto");
  rig.put(".orch/r/briefs/A-review-1.md", "GOAL 重点看并发\n");
  handIn(commit());
  wait();
  expect(rig.hcCalls()).toContain("重点看并发");
});
