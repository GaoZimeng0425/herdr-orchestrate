import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, statSync, utimesSync } from "node:fs";
import { makeRig, type Rig } from "./testkit";

// orch wait：等到有事要处理才返回，说清是谁、什么情况、下一步做什么。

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

const ok = (r: { code: number | null; out: string; err: string }) => {
  expect(r.err).toBe("");
  return r.out;
};
const build = (id = "A", ...more: string[]) => rig.orch("spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t", ...more);
function commit(id = "A"): string {
  const dir = `${rig.root}/repo-${id}`;
  rig.sh(["sh", "-c", "echo x >> code.txt && git add -A && git commit -q -m v"], dir);
  return rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
}
const review = (sha: string, id = "A") => rig.orch("spawn", "r", id, "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);

/** 假 hc：每个终端的状态写在 state-<地址> 里，没写就是 working；wait 依次执行 waits 里的动作，最后一个之后都是到点 */
function world(states: Record<string, object>, waits: readonly string[] = []) {
  for (const [address, info] of Object.entries(states)) rig.sh(["sh", "-c", 'printf %s "$1" > "$2"', "_", JSON.stringify(info), `${rig.root}/state-${address}`]);
  const steps = waits.map((w, i) => `${i + 1}) ${w} ;;`).join("\n");
  rig.stub("hc", `echo "$*" >> '${rig.root}/hc2.log'
case "$1" in
  get) f='${rig.root}/state-'"$3"; if [ -e "$f" ]; then cat "$f"; else echo '{"state":"live","turn":1,"status":{"state":"working"}}'; fi ;;
  wait) n=$(grep -c '^wait' '${rig.root}/hc2.log'); case $n in
${steps}
*) sleep 1; echo '{"reason":"timeout","children":[]}' ;; esac ;;
esac`);
}
const NEWS = `echo '{"reason":"children","children":[{"terminal":"t91","reason":"status"}]}'`;
const laps = () => rig.sh(["sh", "-c", `grep -c '^wait' '${rig.root}/hc2.log'`]).out.trim();
const wait = (seconds = "3") => rig.orch("wait", "r", "--timeout", seconds);
const deliver = (outcome: string, extra = {}) => rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome, ...extra }));
/** 让到现在为止的事都像是十分钟前发生的：刚起来、刚发的，orch wait 不急着报 */
const older = () => {
  const ago = 10 * 60_000;
  rig.editRun((s) => JSON.parse(JSON.stringify(s), (k, v) => (k === "owes" ? v - ago : v)));
  const dir = `${rig.repo}/.orch/r/results`;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const t = new Date(statSync(`${dir}/${f}`).mtimeMs - ago);
    utimesSync(`${dir}/${f}`, t, t);
  }
};

test("a delivered result ends the wait and names the next command", () => {
  build();
  deliver("succeeded");
  world({});
  const r = wait();
  expect(r.err).toBe("");
  expect(r.out).toContain("orch result r A implementer");
  // 一直没去读：不再为它立刻返回，但每次都列着
  const again = wait("1");
  expect(again.out).toContain("还没处理");
  expect(again.out).toContain("orch result r A implementer");
  rig.orch("result", "r", "A", "implementer");
  expect(wait("1").out).not.toContain("orch result");
});

test("news that needs nothing done does not wake the coordinator", () => {
  build();
  world({}, [NEWS, NEWS, `printf '{"task":"A","role":"implementer","outcome":"succeeded"}' > '${rig.repo}/.orch/r/results/A-implementer-1.json'; ${NEWS}`]);
  expect(wait("20").out).toContain("orch result r A implementer");
  expect(laps()).toBe("3");
});

test("a message for the coordinator ends the wait at once", () => {
  build();
  world({}, [`echo '{"reason":"message","children":[]}'`]);
  const r = wait("20");
  expect(r.out).toContain("消息");
  expect(laps()).toBe("1");
});

test("workers that stopped without a result are told apart", () => {
  build();
  older();
  world({ t91: { state: "live", turn: 2, status: { state: "idle" } } });
  expect(wait().out).toMatch(/A.*implementer.*没交结果[\s\S]*hc read t91/);
  world({ t91: { state: "live", turn: 3, status: { state: "blocked" } } });
  expect(wait().out).toMatch(/对话框[\s\S]*hc read t91/);
  world({ t91: { state: "live", turn: 4, status: { state: "error" } } });
  expect(wait().out).toMatch(/出错[\s\S]*failure\.md/);
  world({ t91: { state: "finished", turn: 4, exit_code: 1 } });
  expect(wait().out).toMatch(/退出[\s\S]*failure\.md/);
});

test("a terminal that cannot be reached is not taken for one that ended", () => {
  build();
  older();
  rig.stub("hc", `case "$1" in get) echo 'machine down' >&2; exit 1 ;; wait) echo '{"reason":"timeout","children":[]}' ;; esac`);
  const r = wait("1");
  expect(r.out).toContain("查不到");
  expect(r.out).not.toContain("退出了，没交结果");
});

test("an implementer resting while its work is reviewed is not reported, until it is sent a fix", () => {
  build();
  const sha = commit();
  deliver("succeeded", { branch: "orch/r/A", head_sha: sha });
  rig.orch("result", "r", "A", "implementer");
  review(sha);
  world({ t91: { state: "live", turn: 2, status: { state: "idle" } } });
  expect(wait("1").out).not.toContain("implementer");

  rig.stub("hc", rig.liveHc());
  rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [{ file: "a.ts", line: 1, severity: "major", summary: "x", evidence: "x" }], coverage: [{ n: 1, status: "pass", evidence: "看过" }] }));
  rig.orch("result", "r", "A", "reviewer");
  expect(rig.orch("fix", "r", "A").code).toBe(0);
  older();
  world({ t91: { state: "live", turn: 3, status: { state: "idle" } } });
  expect(wait().out).toMatch(/A.*implementer.*没交结果/);
});

test("a worker waiting for an answer is listed, and its next result still ends the wait", () => {
  build();
  deliver("blocked", { questions: ["选哪个"] });
  rig.orch("result", "r", "A", "implementer");
  older();
  world({ t91: { state: "live", turn: 2, status: { state: "idle" } } });
  expect(wait("1").out).toMatch(/等你答复.*A/);
  deliver("succeeded");
  expect(wait().out).toContain("orch result r A implementer");
});

test("a worker that never got its task can be handed it without retyping anything", () => {
  rig.stub("hc", `echo "$*" >> '${rig.root}/hc3.log'
case "$1" in run) echo '{"address":"t91"}' ;; get) echo '{"state":"live","status":{"state":"blocked"}}' ;; esac`);
  expect(build().code).toBe(2);
  older();
  world({ t91: { state: "live", turn: 1, status: { state: "blocked" } } });
  expect(wait().out).toContain("orch deliver r A implementer");
  rig.stub("hc", rig.liveHc());
  expect(rig.orch("deliver", "r", "A", "implementer").err).toBe("");
  expect(rig.hcCalls()).toContain("GOAL x");
});

test("with nobody working the wait does not hang", () => {
  world({});
  const r = wait("20");
  expect(r.code).toBe(0);
  expect(r.out).toContain("没有在干活的");
});

test("a worker that stopped but may go on by itself is waited for the second time", () => {
  build();
  older();
  world({ t91: { state: "live", turn: 2, status: { state: "idle" } } });
  expect(wait("20").out).toContain("要处理：");
  // 用量恢复，它接着做完了；成功了不发消息
  world({ t91: { state: "live", turn: 2, status: { state: "idle" } } }, [NEWS, `printf '{"task":"A","role":"implementer","outcome":"succeeded"}' > '${rig.repo}/.orch/r/results/A-implementer-1.json'; ${NEWS}`]);
  expect(wait("20").out).toContain("orch result r A implementer");
});

test("one that will not come back by itself does not keep the wait open", () => {
  build();
  older();
  world({ t91: { state: "finished", turn: 1, exit_code: 1 } });
  wait("20");
  const began = Date.now();
  expect(wait("30").out).toContain("没有在干活的");
  expect(Date.now() - began).toBeLessThan(20_000);
});

test("a task that never went out is not shown as being worked on", () => {
  build();
  older();
  rig.editRun((s) => JSON.parse(JSON.stringify(s), (k, v) => (k === "delivered" ? false : v)));
  world({ t91: { state: "live", turn: 1, status: {} } });
  const { out } = wait("1");
  expect(out).toContain("orch deliver r A implementer");
  expect(out).not.toContain("还在干");
});

test("an old ledger is pointed at hc wait", () => {
  rig.editRun(({ tracked: _, ...s }) => s);
  expect(wait().err).toContain("hc wait --children any");
});

test("a rewrite that was asked for is waited for, and reported when it does not come", () => {
  build();
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "好了" }));
  world({});
  expect(wait().out).toContain("orch result r A implementer");
  expect(rig.orch("result", "r", "A", "implementer").err).toContain("orch tell r A implementer");
  // 还没让它重写，它在干活：不空转
  expect(wait("1").out).toContain("还在干");
  rig.stub("hc", rig.liveHc());
  expect(rig.orch("tell", "r", "A", "implementer", "--text", "结果文件格式不对，重写").err).toBe("");
  expect(rig.hcCalls()).toContain("A 指令: 结果文件格式不对，重写");
  world({});
  expect(wait("1").out).not.toContain("交了结果");
  older();
  world({ t91: { state: "live", turn: 3, status: { state: "idle" } } });
  expect(wait().out).toMatch(/A.*implementer.*没交结果/);
  deliver("succeeded");
  expect(wait().out).toContain("orch result r A implementer");
});

test("an answered worker owes a result again", () => {
  build();
  deliver("blocked", { questions: ["选哪个"] });
  rig.orch("result", "r", "A", "implementer");
  rig.put(".orch/r/briefs/a.md", "选第二个");
  expect(rig.orch("tell", "r", "A", "implementer", "--note", ".orch/r/briefs/a.md").err).toBe("");
  expect(rig.hcCalls()).toContain(`A 答复: 见 ${rig.repo}/.orch/r/briefs/A-note1.md`);
  expect(rig.store("briefs/A-note1.md")).toContain("选第二个");
  expect(rig.store("briefs/A-note1.md")).toContain("1. 不 push");
  older();
  world({ t91: { state: "live", turn: 5, status: { state: "idle" } } });
  expect(wait().out).toMatch(/A.*implementer.*没交结果/);
});

test("a finished worker that is given more to do is watched again", () => {
  build();
  deliver("succeeded");
  rig.orch("result", "r", "A", "implementer");
  rig.orch("tell", "r", "A", "implementer", "--text", "顺手补个测试");
  older();
  world({ t91: { state: "live", turn: 5, status: { state: "blocked" } } });
  expect(wait().out).toMatch(/对话框/);
});

test("orch tell needs one line or a file", () => {
  build();
  expect(rig.orch("tell", "r", "A", "implementer").code).toBe(64);
  expect(rig.orch("tell", "r", "A", "implementer", "--text", "一\n二").err).toContain("--note");
  expect(rig.orch("tell", "r", "A", "reviewer", "--text", "x").code).toBe(1);
});

test("a task that may already have arrived is not called unsent", () => {
  rig.stub("hc", rig.liveHc().replace('{"started":true}', '{"started":false}'));
  expect(build().code).toBe(3);
  older();
  world({ t91: { state: "live", turn: 1, status: { state: "idle" } } });
  const out = wait().out;
  expect(out).toContain("没确认送达");
  expect(out).not.toContain("任务还没发");
});

test("done is how a real agent says its turn is over", () => {
  build();
  older();
  world({ t91: { state: "live", turn: 2, status: { state: "done" } } });
  expect(wait().out).toMatch(/A.*implementer.*没交结果/);
});

test("reading a result proves the task arrived", () => {
  rig.stub("hc", rig.liveHc().replace('{"started":true}', '{"started":false}'));
  expect(build().code).toBe(3);
  rig.stub("hc", rig.liveHc());
  deliver("blocked", { questions: ["选哪个"] });
  rig.orch("result", "r", "A", "implementer");
  expect(rig.orch("tell", "r", "A", "implementer", "--text", "选第二个").err).toBe("");
  expect(rig.orch("deliver", "r", "A", "implementer").code).toBe(1);
});

test("a verified task whose worker was given more to do is still watched", () => {
  build();
  const sha = commit();
  deliver("succeeded", { branch: "orch/r/A", head_sha: sha });
  rig.orch("result", "r", "A", "implementer");
  review(sha);
  rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }] }));
  // 它还没停下，所以没被关掉
  rig.stub("hc", `if [ "$1" = get ]; then echo '{"state":"live","status":{"state":"working"}}'; exit 0; fi\n${rig.liveHc()}`);
  rig.orch("result", "r", "A", "reviewer");
  expect(rig.unit("A")?.state).toBe("verified");
  rig.orch("tell", "r", "A", "implementer", "--text", "rebase 到主线");
  deliver("succeeded", { branch: "orch/r/A", head_sha: sha, evidence: ["rebased"] });
  world({});
  expect(wait().out).toContain("orch result r A implementer");
  rig.orch("result", "r", "A", "implementer");
  expect(wait("1").out).not.toContain("A 的");
});

test("a task that was given up is no longer waited for", () => {
  build();
  older();
  rig.orch("mark", "r", "A", "failed");
  world({ t91: { state: "finished", turn: 1, exit_code: 1 } });
  expect(wait("1").out).not.toContain("A 的");
});

test("a second dialog wakes the coordinator again", () => {
  build();
  older();
  const at = (ms: number) => ({ t91: { state: "live", turn: 3, status_ms: ms, status: { state: "blocked" } } });
  world(at(1));
  expect(wait("1").out).toContain("要处理");
  expect(wait("1").out).not.toContain("要处理：");
  world(at(2));
  expect(wait("1").out).toContain("要处理：");
});

test("a line that breaks twice is reported twice", () => {
  build();
  older();
  const down = () => rig.stub("hc", `case "$1" in get) echo down >&2; exit 1 ;; wait) echo '{"reason":"timeout","children":[]}' ;; esac`);
  down();
  expect(wait("1").out).toContain("要处理：");
  world({});
  expect(wait("1").out).toContain("还在干");
  down();
  expect(wait("1").out).toContain("要处理：");
});

test("reading an older result does not settle what was asked for since", () => {
  build();
  deliver("succeeded");
  Bun.sleepSync(20);
  rig.orch("tell", "r", "A", "implementer", "--text", "再补一个测试");
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  older();
  world({ t91: { state: "live", turn: 5, status: { state: "idle" } } });
  expect(wait().out).toMatch(/A.*implementer.*没交结果/);
});

test("notes sent side by side do not share a file", async () => {
  build();
  rig.orch("spawn", "r", "A", "explorer", "--brief", BRIEF);
  for (let i = 0; i < 4; i++) {
    rig.put(".orch/r/briefs/x.md", `给实现者 ${i}`);
    rig.put(".orch/r/briefs/y.md", `给调研 ${i}`);
    await Promise.all([rig.orchAsync("tell", "r", "A", "implementer", "--note", ".orch/r/briefs/x.md"), rig.orchAsync("tell", "r", "A", "explorer", "--note", ".orch/r/briefs/y.md")]);
  }
  const files = [...rig.hcCalls().matchAll(/A-note\d+\.md/g)].map((m) => m[0]);
  expect(new Set(files).size).toBe(8);
});

test("a rewrite left on the other machine is found instead of the old one", () => {
  const far = `${rig.root}/far`;
  rig.put(".orch.toml", `[implementer]\nskills = []\n[machines.m]\nrepo = "${far}"\nspace = "s"\ncoordinator = "c"\n`);
  rig.sh(["git", "clone", "-q", rig.repo, far]);
  // 那台上的结果文件在 stray 里：cat / test 读结果路径时换过去
  const stray = `${rig.root}/stray.json`;
  rig.stub("hc", `if [ "$1" = exec ]; then shift 6; case "$*" in *results/A-implementer-1.json) [ -e '${stray}' ] || exit 1; if [ "$1" = cat ]; then cat '${stray}'; elif [ "$1" = sh ]; then "$1" "$2" "$3" "$4" '${stray}'; fi; exit 0 ;; esac; exec "$@"; fi\n${rig.liveHc()}`);
  expect(build("A", "--on", "m").err).toBe("");
  deliver("succeeded");
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  rig.orch("tell", "r", "A", "implementer", "--text", "再补一个测试");
  expect(rig.orch("result", "r", "A", "implementer").out).toContain("上次读过的那份");
  // 很早以前错放在那台的不算
  rig.sh(["sh", "-c", `echo '{"old":1}' > '${stray}' && touch -t 202001010000 '${stray}'`]);
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  rig.sh(["sh", "-c", `echo '{"new":1}' > '${stray}'`]);
  const r = rig.orch("result", "r", "A", "implementer");
  expect(r.code).toBe(1);
  expect(r.err).toContain("m 本地");
});

test("a task that did arrive can be talked to instead of being sent again", () => {
  rig.stub("hc", rig.liveHc().replace('{"started":true}', '{"started":false}'));
  expect(build().code).toBe(3);
  older();
  const at = (ms: number) => ({ t91: { state: "live", turn: 1, status_ms: ms, status: { state: "blocked" } } });
  world(at(1));
  expect(wait("1").out).toContain("要处理：");
  world(at(2));
  expect(wait("1").out).toContain("要处理：");
  rig.stub("hc", rig.liveHc());
  expect(rig.orch("tell", "r", "A", "implementer", "--text", "接着做").err).toBe("");
  expect(rig.orch("deliver", "r", "A", "implementer").err).toContain("已经送达过");
});

test("a result handed in again word for word still counts", () => {
  build();
  deliver("succeeded");
  rig.orch("result", "r", "A", "implementer");
  rig.orch("tell", "r", "A", "implementer", "--text", "再跑一遍测试");
  Bun.sleepSync(20);
  deliver("succeeded");
  world({ t91: { state: "live", turn: 5, status: { state: "done" } } });
  expect(wait().out).toContain("orch result r A implementer");
  expect(ok(rig.orch("result", "r", "A", "implementer"))).not.toContain("还没交新的");
  expect(wait("1").out).not.toContain("A 的");
});

test("a dialog that keeps the task from being sent is reported at once", () => {
  rig.stub("hc", rig.liveHc().replace('{"started":true}', '{"started":false}'));
  build();
  world({ t91: { state: "live", turn: 0, status: { state: "blocked" } } });
  expect(wait("1").out).toContain("要处理：");
});

test("a worker that stops right after it was sent something is looked at as soon as that can be trusted", () => {
  build();
  // 发出去 13 秒了，再过 2 秒就能信它的状态；不能等到下一次每分钟的自查
  rig.editRun((s) => JSON.parse(JSON.stringify(s), (k, v) => (k === "owes" ? Date.now() - 13_000 : v)));
  world({ t91: { state: "live", turn: 3, status: { state: "done" } } });
  expect(wait("30").out).toMatch(/A.*implementer.*没交结果/);
  const asked = [...rig.sh(["cat", `${rig.root}/hc2.log`]).out.matchAll(/--timeout (\d+)/g)].map((m) => Number(m[1]));
  expect(asked.length).toBeGreaterThan(0);
  expect(Math.max(...asked)).toBeLessThanOrEqual(3);
});
