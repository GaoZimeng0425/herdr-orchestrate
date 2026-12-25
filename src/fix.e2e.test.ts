import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { makeRig, type Rig } from "./testkit";

// orch fix：把评审要修的条目写成文件，发给原来的实现者。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
let rig: Rig;

beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const task = (id: string) => `[[tasks]]\nid = "${id}"\ntitle = "任务${id}"\nrole = "implementer"\ndeps = []\nfiles = ["src/same/"]\nverify = "bun test src/${id}"\n`;
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A")}${task("B")}`);
  rig.put(".orch/r/standing.md", "1. 不 push\n");
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
});
afterEach(() => rig.dispose());

const build = (id = "A", ...more: string[]) => rig.orch("spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t", ...more);
function commit(id = "A"): string {
  const dir = `${rig.root}/repo-${id}`;
  rig.sh(["sh", "-c", "echo x >> code.txt && git add -A && git commit -q -m v"], dir);
  return rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
}
const review = (sha: string, id = "A") => rig.orch("spawn", "r", id, "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
const worker = (id: string, role: string) => JSON.parse(rig.store("run.json")).tasks[id].workers.findLast((w: { role: string }) => w.role === role);

const finding = (summary: string, severity = "major") => ({ file: "a.ts", line: 3, severity, summary, evidence: `复现：${summary}` });
function verdict(n: number, sha: string, over: Record<string, unknown> = {}, id = "A") {
  rig.put(`.orch/r/results/${id}-reviewer-${n}.json`, JSON.stringify({ task: id, role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }], ...over }));
  return rig.orch("result", "r", id, "reviewer");
}
/** 走到评审要修；返回评的提交 */
function toFixing(n: number, summary: string): string {
  const sha = commit();
  expect(review(sha).code).toBe(0);
  verdict(n, sha, { findings: [finding(summary), finding("命名含糊", "minor")] });
  expect(rig.unit("A")?.state).toBe("fixing");
  return sha;
}
const sent = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("send") && l.includes("修复"));

test("orch fix writes what has to change and sends it to the implementer", () => {
  build();
  const sha = commit();
  review(sha);
  const out = verdict(1, sha, { findings: [finding("没处理空值"), finding("命名含糊", "minor")] }).out;
  expect(out).toContain("orch fix r A");

  const r = rig.orch("fix", "r", "A");
  expect(r.err).toBe("");
  const text = rig.store("briefs/A-fix1.md");
  expect(text).toContain("[major] a.ts:3 没处理空值");
  expect(text).toContain("复现：没处理空值");
  expect(text).toContain(sha);
  expect(text).toContain("bun test src/A");
  expect(text).toContain("results/A-implementer-1.json");
  expect(text).toContain("1. 不 push");
  // minor 留到收尾，不夹在里面
  expect(text).not.toContain("命名含糊");
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toContain("t91");
  expect(sent()[0]).toContain(`${rig.repo}/.orch/r/briefs/A-fix1.md`);

  // 同一份清单不发第二遍
  const twice = rig.orch("fix", "r", "A");
  expect(twice.code).toBe(1);
  expect(twice.err).toContain("已经发过");
  expect(sent()).toHaveLength(1);
});

test("a failed verification is sent with the command and its output", () => {
  build();
  const sha = commit();
  review(sha);
  verdict(1, sha, { verdict: "verifier-failed", evidence: [{ cmd: "bun test", result: "2 fail" }] });
  expect(rig.orch("fix", "r", "A").err).toBe("");
  expect(rig.store("briefs/A-fix1.md")).toContain("bun test");
  expect(rig.store("briefs/A-fix1.md")).toContain("2 fail");
});

test("a failed verification is kept next to the findings, and without any detail it is not sent", () => {
  build();
  const sha = commit();
  review(sha);
  verdict(1, sha, { verdict: "verifier-failed", findings: [finding("甲")], evidence: [{ cmd: "tsc", result: "0 errors" }, { cmd: "bun test", result: "2 fail" }] });
  expect(rig.orch("fix", "r", "A").err).toBe("");
  const text = rig.store("briefs/A-fix1.md");
  expect(text).toContain("甲");
  expect(text).toContain("2 fail");
  // 分不出哪条命令没过，就不能说 tsc 没过
  expect(text).not.toContain("没过：tsc");
  const v2 = commit();
  review(v2);
  verdict(2, v2, { verdict: "verifier-failed" });
  expect(rig.orch("fix", "r", "A").err).toContain("--note");
  expect(sent()).toHaveLength(1);
});

test("what was waived with orch accept does not come back in a later fix", () => {
  build();
  toFixing(1, "标错的");
  expect(rig.orch("accept", "r", "A", "--reason", "不影响行为").code).toBe(0);
  rig.orch("mark", "r", "A", "fixing");
  rig.put(".orch/r/briefs/n.md", "真正要修的");
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md").err).toBe("");
  expect(rig.store("briefs/A-fix1.md")).not.toContain("标错的");
});

test("running the very same fix again sends nothing", () => {
  build();
  toFixing(1, "甲");
  rig.put(".orch/r/briefs/n.md", "补充");
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md").err).toBe("");
  const again = rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md");
  expect(again.code).toBe(1);
  expect(again.err).toContain("已经发过");
  expect(sent()).toHaveLength(1);
});

test("the same note is not sent twice", () => {
  build();
  toFixing(1, "甲");
  rig.put(".orch/r/briefs/n.md", "补充");
  rig.orch("fix", "r", "A");
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md").code).toBe(0);
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md").err).toContain("已经发过");
  expect(sent()).toHaveLength(2);
});

test("an unconfirmed send is not repeated unless asked to", () => {
  build();
  toFixing(1, "甲");
  rig.stub("hc", rig.liveHc().replace('"started\\":true', '"started\\":false').replace('{"started":true}', '{"started":false}'));
  const r = rig.orch("fix", "r", "A");
  expect(r.code).toBe(3);
  expect(r.err).toContain("hc read t91");
  rig.stub("hc", rig.liveHc());
  expect(rig.orch("fix", "r", "A").err).toContain("--again");
  expect(rig.orch("fix", "r", "A", "--again").err).toBe("");
  expect(rig.store("briefs/A-fix1.md")).toContain("甲");
  expect(worker("A", "implementer").fixes).toHaveLength(1);
});

test("only a task that needs fixing can be sent one", () => {
  expect(rig.orch("fix", "r", "A").code).toBe(1);
  build();
  expect(rig.orch("fix", "r", "A").err).toContain("running");
  expect(sent()).toHaveLength(0);
});

test("a changed verdict has nothing to copy, so the coordinator has to say what", () => {
  build();
  const sha = commit();
  review(sha);
  verdict(1, sha);
  rig.orch("mark", "r", "A", "fixing");
  expect(rig.orch("fix", "r", "A").err).toContain("--note");
  rig.put(".orch/r/briefs/n.md", "第 2 条其实会丢数据，要修");
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md").err).toBe("");
  expect(rig.store("briefs/A-fix1.md")).toContain("第 2 条其实会丢数据");
});

test("a fix waits when someone else took the files", () => {
  build();
  const sha = commit();
  review(sha);
  verdict(1, sha);
  expect(build("B").code).toBe(0);
  rig.orch("mark", "r", "A", "fixing");
  rig.put(".orch/r/briefs/n.md", "要修");
  const r = rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md");
  expect(r.code).toBe(1);
  expect(r.err).toContain("等 B 到 verified");
  expect(sent()).toHaveLength(0);
  expect(rig.orch("fix", "r", "A", "--note", ".orch/r/briefs/n.md", "--allow-overlap").code).toBe(0);
});

test("after two rounds the same worker is not asked again; the list is left for the next one", () => {
  build();
  toFixing(1, "甲");
  expect(rig.orch("fix", "r", "A").code).toBe(0);
  toFixing(2, "乙");
  expect(rig.orch("fix", "r", "A").code).toBe(0);
  toFixing(3, "丙");
  const r = rig.orch("fix", "r", "A");
  expect(r.code).toBe(6);
  expect(r.err).toContain("A-fix3.md");
  expect(rig.store("briefs/A-fix3.md")).toContain("丙");
  expect(sent()).toHaveLength(2);
  // 换人以后重新数
  expect(build().code).toBe(0);
  toFixing(4, "丁");
  expect(rig.orch("fix", "r", "A").code).toBe(0);
  expect(sent().at(-1)).toContain(worker("A", "implementer").address);
});

test("a repair going in circles is not sent, and orch result does not suggest it", () => {
  build();
  const sha = toFixing(1, "甲");
  rig.orch("fix", "r", "A");
  review(sha);
  const r = verdict(2, sha, { findings: [finding("甲")] });
  expect(r.code).toBe(6);
  expect(r.out).not.toContain("orch fix");
  expect(rig.orch("fix", "r", "A").code).toBe(6);
  expect(sent()).toHaveLength(1);
});

test("a worker that is gone or stuck gets nothing, and it is not marked as sent", () => {
  build();
  toFixing(1, "甲");
  rig.stub("hc", `case "$1" in get) echo '{"state":"finished","exit_code":1}' ;; esac`);
  const gone = rig.orch("fix", "r", "A");
  expect(gone.code).toBe(3);
  expect(gone.err).toContain("orch spawn r A implementer");
  expect(gone.err).toContain("A-fix1.md");
  rig.stub("hc", `case "$1" in get) echo '{"state":"live","status":{"state":"blocked"}}' ;; read) echo 要不要继续 ;; esac`);
  const stuck = rig.orch("fix", "r", "A");
  expect(stuck.code).toBe(2);
  expect(stuck.err).toContain("要不要继续");
  rig.stub("hc", rig.liveHc());
  expect(rig.orch("fix", "r", "A").code).toBe(0);
  // 内容一样的清单不重复写
  expect(rig.exists("briefs/A-fix2.md")).toBe(false);
});

test("an old ledger is told how to do it by hand", () => {
  rig.editRun(({ tracked: _, ...s }) => s);
  const r = rig.orch("fix", "r", "A");
  expect(r.code).toBe(1);
  expect(r.err).toContain("hc send");
});

test("a serious problem from an earlier task is listed on its own, not with the ones to copy", () => {
  build();
  const sha = commit();
  review(sha);
  const out = verdict(1, sha, { findings: [finding("前面任务带来的（本来算 major）：登录失败返回 500", "minor"), finding("原来就有（本来算 major）：没处理空值", "minor"), finding("命名含糊", "minor")] }).out;
  // 不是这个任务的问题，任务照样通过
  expect(rig.unit("A")?.state).toBe("verified");
  const [own, copy] = [out.indexOf("要另派任务修"), out.indexOf("followups.md 抄这些")];
  expect(own).toBeGreaterThan(-1);
  expect(copy).toBeGreaterThan(own);
  expect(out.slice(own, copy)).toContain("a.ts:3\t前面任务带来的（本来算 major）：登录失败返回 500");
  expect(out.slice(own, copy)).toContain("plan.toml");
  expect(out.slice(copy)).not.toContain("登录失败返回 500");
  expect(out.slice(copy)).toContain("没处理空值");
  expect(out.slice(copy)).toContain("命名含糊");
});

test("with nothing left to copy, only the ones that need a task are listed", () => {
  build();
  const sha = commit();
  review(sha);
  const out = verdict(1, sha, { findings: [finding("前面任务带来的（本来算 blocker）：启动就崩", "minor")] }).out;
  expect(out).toContain("要另派任务修");
  expect(out).not.toContain("followups.md 抄这些");
});
