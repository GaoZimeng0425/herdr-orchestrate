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

function setup(verify: string, mode = "auto", more = ""): void {
  expect(rig.orch("init", "r", "--mode", mode, "--design", "light").code).toBe(0);
  rig.put(".orch/r/plan.toml", `goal = "g"\n[[tasks]]\nid = "A"\ntitle = "登录"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = ${JSON.stringify(verify)}\n${more}`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
  expect(rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--title", "登录").err).toBe("");
}
const dir = () => `${rig.root}/repo-A`;
const dir2 = () => `${rig.root}/repo-A2`;
const count = () => rig.sh(["sh", "-c", `cat '${rig.root}/count' 2>/dev/null | wc -l`]).out.trim();
function commit(): string {
  rig.sh(["sh", "-c", "echo x >> a.txt && git add a.txt && git commit -q -m v"], dir());
  return rig.sh(["git", "rev-parse", "HEAD"], dir()).out.trim();
}
/** 像 worker 那样：带着标记，在自己的目录里跑 */
const check = () => rig.sh(["env", "ORCH_WORKER=1", rig.orchPath, "check", "r", "A", "--repo", rig.repo], dir());
/** 交结果，等评审自动起来，返回发给评审者的话 */
function review(sha: string, branch = ""): string {
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", head_sha: sha, branch }));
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
  expect(check().out).toContain("1 次没有过");
  const told = review(sha);
  expect(told).toContain("过了，不用重跑");
  const log = told.match(/1 次没有过：\[VERIFY_FAILED\] 没过，退出码 1，输出在 (\S+?\.log)/)?.[1] ?? "";
  expect(rig.sh(["cat", log]).out).toContain("超时了");
});

test("a check that never went green is not passed off as one that did", () => {
  setup("false");
  const sha = commit();
  check();
  const told = review(sha);
  expect(told).toContain("[VERIFY_FAILED] 没过，退出码 1");
  expect(told).not.toContain("过了，不用重跑");
});

test("a commit that stays red is not run whole again and again", () => {
  setup(`echo x >> '${rig.root}/count'; exit 3`);
  commit();
  expect(check().err).toContain("[VERIFY_FAILED] 没过，退出码 3");
  expect(check().err).toContain("[VERIFY_FAILED]");
  const third = check();
  expect(third.code).toBe(1);
  expect(third.err).toContain("[CHECK_LIMIT]");
  expect(third.err).toContain("退出码 3");
  expect(count()).toBe("2");
  // 改了代码就重新算
  commit();
  expect(check().err).toContain("[VERIFY_FAILED]");
  expect(count()).toBe("3");
});

test("a command that is not there is told apart from a red test", () => {
  setup("no-such-command-here");
  const sha = commit();
  expect(check().err).toContain("[VERIFY_CANNOT_RUN] 没过，退出码 127：有命令找不到");
  expect(review(sha)).toContain("[VERIFY_CANNOT_RUN]");
});

test("a red run that also leaves files behind still counts, and says what it left", () => {
  setup(`echo x >> '${rig.root}/count'; echo t > left.txt; exit 1`);
  const sha = commit();
  for (let i = 0; i < 2; i++) {
    const r = check();
    expect(r.err).toContain("[VERIFY_FAILED] 没过，退出码 1");
    expect(r.err).toContain("left.txt");
    rig.sh(["rm", "left.txt"], dir());
  }
  expect(check().err).toContain("[CHECK_LIMIT]");
  expect(count()).toBe("2");
  expect(review(sha)).toContain("[VERIFY_FAILED]");
});

test("each reason a task cannot be checked is its own", () => {
  setup("true");
  const at = (...args: string[]) => rig.sh(["env", "ORCH_WORKER=1", rig.orchPath, "check", ...args, "--repo", rig.repo], dir()).err;
  expect(at("r", "NOPE")).toContain("[NO_TASK]");
  expect(at("nope", "A")).toContain("[NO_RUN]");
  rig.editRun((s) => { const tasks = s.tasks as Record<string, { workers: object[] }>; return { ...s, tasks: { ...tasks, A: { ...tasks.A, workers: tasks.A!.workers.map((w) => ({ ...w, machine: "mini" })) } } }; });
  expect(at("r", "A")).toContain("[OTHER_MACHINE]");
});

/** 账本里记过的几遍 */
const ranBefore = (sha: string, cmd: string, ...runs: object[]) => rig.editRun((s) => {
  const tasks = s.tasks as Record<string, object>;
  return { ...s, tasks: { ...tasks, A: { ...tasks.A, checks: runs.map((r, i) => ({ sha, cmd, log: `${rig.repo}/.orch/r/results/A-check-${i + 1}.log`, passed: false, ...r })) } } };
});
const late = (minutes: number) => ({ minutes, error: { code: "VERIFY_TIMED_OUT", message: `跑了 ${minutes} 分钟没跑完` } });

test("runs that ran out of a shorter time do not count once there is more of it", () => {
  setup(`echo x >> '${rig.root}/count'`);
  const sha = commit();
  const cmd = `echo x >> '${rig.root}/count'`;
  ranBefore(sha, cmd, late(30), late(30));
  expect(check().err).toContain("[CHECK_LIMIT]");
  expect(count()).toBe("0");
  ranBefore(sha, cmd, late(5), late(5));
  expect(check().err).toBe("");
  expect(count()).toBe("1");
});

test("a run that ran out of a shorter time is not held up to the reviewer once there is more of it", () => {
  setup("true");
  const sha = commit();
  ranBefore(sha, "true", late(5));
  expect(review(sha)).not.toContain(RAN);
});

test("runs recorded before there were reasons still read as red", () => {
  setup("true");
  const sha = commit();
  ranBefore(sha, "true", {});
  expect(review(sha)).toContain("[VERIFY_FAILED] 没过，输出在");
});

test("a check that ran out of time is told apart from one that went red", () => {
  setup("echo 跑到第三条; sleep 300");
  rig.put(".orch.toml", `[defaults]\nverify_minutes = 1\n${rig.sh(["cat", ".orch.toml"]).out}`);
  const sha = commit();
  const r = check();
  expect(r.code).toBe(1);
  expect(r.err).toContain("[VERIFY_TIMED_OUT] 跑了 1 分钟没跑完");
  expect(r.err).toContain("跑到第三条");
  expect(r.err).toContain("verify_minutes");
  // 之后调大了时限，靠它认出这一遍不算了
  expect(JSON.parse(rig.store("run.json")).tasks.A.checks).toMatchObject([{ minutes: 1, passed: false }]);
  const told = review(sha);
  expect(told).toContain("[VERIFY_TIMED_OUT] 跑了 1 分钟没跑完");
  expect(told.slice(told.indexOf(RAN)).split("\n\n")[0]).not.toContain("没过");
}, 120_000);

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

/** 项目要求 worker 用自己的命令建目录 */
const OWN = '[implementer]\nskills = []\nworktree = "none"\n[reviewer]\nskills = []\n[explorer]\nskills = []\n';

test("a worker that makes its own worktree checks in there, and the reviewer does not run it again", () => {
  rig.put(".orch.toml", OWN);
  setup(`echo x >> '${rig.root}/count'`);
  expect(rig.hcCalls()).toMatch(/自己建的 worktree 里运行：\n.*check r A/);
  rig.sh(["git", "worktree", "add", "-q", "-b", "mine", dir()]);
  const sha = commit();
  expect(check().err).toBe("");
  expect(check().out).toContain("不重跑");
  expect(count()).toBe("1");
  expect(review(sha, "mine")).toContain("过了，不用重跑");
});

test("a worker in the user's own checkout, or in another repository, checks by hand", () => {
  rig.put(".orch.toml", OWN);
  setup(`echo x >> '${rig.root}/count'`);
  const other = `${rig.root}/other`;
  rig.sh(["git", "init", "-q", other]);
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "init"], other);
  [rig.repo, other, rig.root].forEach((at) => {
    const r = rig.sh([rig.orchPath, "check", "r", "A", "--repo", rig.repo], at);
    expect(r.code).toBe(1);
    expect(r.err).toContain("evidence");
  });
  expect(count()).toBe("0");
});

test("the user's own checkout is not taken for the worker's when the run lives in a worktree", () => {
  rig.put(".orch.toml", OWN);
  setup(`echo x >> '${rig.root}/count'`);
  const desk = `${rig.root}/desk`;
  rig.sh(["git", "worktree", "add", "-q", "--detach", desk]);
  rig.sh(["sh", "-c", `cp -R .orch .orch.toml '${desk}/' && sed 's|"repo": "[^"]*"|"repo": "${desk}"|' .orch/r/run.json > '${desk}/.orch/r/run.json'`]);
  const r = rig.sh([rig.orchPath, "check", "r", "A", "--repo", desk]);
  expect(r.err).toContain("evidence");
  expect(count()).toBe("0");
});

test("somebody who only reads is not told to check", () => {
  setup("true");
  const before = rig.hcCalls().length;
  expect(rig.orch("spawn", "r", "A", "explorer", "--brief", BRIEF).err).toBe("");
  expect(rig.hcCalls().slice(before)).not.toContain("check r A");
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

/** 会一直等到放行的 verify：能趁它在跑的时候做别的事。跑的时候目录里有临时文件，跑完自己收拾；台子拆了也退出 */
const slow = () => `echo $$ >> '${rig.root}/count'; touch tmp.txt; while [ -d '${rig.root}' ] && [ ! -e '${rig.root}/go' ]; do sleep 0.1; done; rm tmp.txt; echo 全绿`;
const letGo = () => rig.sh(["touch", `${rig.root}/go`]);
/** 放在后台跑的 orch check */
function start(env: Record<string, string> = {}) {
  const p = Bun.spawn([rig.orchPath, "check", "r", "A", "--repo", rig.repo], { cwd: dir(), env: { ...rig.env, ORCH_WORKER: "1", ...env }, stdout: "pipe", stderr: "pipe" });
  return { signal: (x: NodeJS.Signals) => p.kill(x), kill: async () => { p.kill(9); await p.exited; }, end: async () => ({ code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() }) };
}
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; !ok(); i++) {
    if (i > 200) throw new Error("等了 20 秒没等到");
    await Bun.sleep(100);
  }
}
const recorded = () => (JSON.parse(rig.store("run.json")) as { tasks: Record<string, { checks?: { sha: string; log: string; passed: boolean }[] }> }).tasks.A?.checks ?? [];

test("a check that was cut off is picked up again, not run a second time next to the first", async () => {
  setup(slow());
  const sha = commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  const second = start();
  await Bun.sleep(1500);
  expect(count()).toBe("1");
  letGo();
  const r = await second.end();
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(recorded()).toMatchObject([{ sha, passed: true }]);
  expect(rig.sh(["cat", recorded()[0]!.log]).out).toBe("全绿\n");
});

test("one that finished with nobody waiting still counts", async () => {
  setup(slow());
  const sha = commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  letGo();
  await until(() => rig.store("results/A-check-1.log").includes("全绿"));
  await Bun.sleep(500);
  expect(check().code).toBe(0);
  expect(count()).toBe("1");
  expect(recorded()).toMatchObject([{ sha, passed: true }]);
});

test("two at once share one run", async () => {
  setup(slow());
  commit();
  const both = [start(), start()];
  await until(() => count() === "1");
  await Bun.sleep(1500);
  letGo();
  expect((await Promise.all(both.map((p) => p.end()))).map((r) => r.code)).toEqual([0, 0]);
  expect(count()).toBe("1");
  expect(recorded().length).toBe(1);
});

test("a new commit stops the check that is still running on the old one", async () => {
  setup(slow());
  commit();
  const old = start();
  await until(() => count() === "1");
  const pid = rig.sh(["cat", `${rig.root}/count`]).out.trim();
  rig.sh(["rm", "tmp.txt"], dir());
  const sha = commit();
  const next = start();
  await until(() => count() === "2");
  expect(rig.sh(["kill", "-0", pid]).code).not.toBe(0);
  letGo();
  expect((await next.end()).code).toBe(0);
  expect((await old.end()).code).toBe(1);
  expect(recorded()).toMatchObject([{ sha, passed: true }]);
  // 各写各的日志：旧的那份停在一半，没有被接着写
  expect(recorded()[0]!.log).toEndWith("A-check-2.log");
  expect(rig.store("results/A-check-1.log")).toBe("");
});

test("one that was killed together with its tests is run again", async () => {
  setup(slow());
  const sha = commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  rig.sh(["pkill", "-9", "-f", `limited.ts.*${rig.root}`]);
  rig.sh(["kill", "-9", rig.sh(["cat", `${rig.root}/count`]).out.trim()]);
  rig.sh(["rm", "tmp.txt"], dir());
  letGo();
  expect(check().code).toBe(0);
  expect(count()).toBe("2");
  expect(recorded()).toMatchObject([{ sha, passed: true }]);
});

test("a worker that moved to another worktree does not wait for the one it left", async () => {
  rig.put(".orch.toml", OWN);
  setup(slow());
  rig.sh(["git", "worktree", "add", "-q", "-b", "mine", dir()]);
  const sha = commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  rig.sh(["git", "worktree", "remove", "--force", dir()]);
  rig.sh(["git", "worktree", "add", "-q", dir2(), "mine"]);
  letGo();
  const r = rig.sh(["env", "ORCH_WORKER=1", rig.orchPath, "check", "r", "A", "--repo", rig.repo], dir2());
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(recorded()).toMatchObject([{ sha, passed: true }]);
});

test("one that ran on files changed in the meantime does not count, even when they were put back", async () => {
  setup(`echo x >> '${rig.root}/count'; while [ -d '${rig.root}' ] && [ ! -e '${rig.root}/go' ]; do sleep 0.1; done; grep -q good a.txt && echo 完`);
  commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  rig.sh(["sh", "-c", "echo good > a.txt"], dir());
  letGo();
  await until(() => rig.store("results/A-check-1.log").includes("完"));
  await Bun.sleep(500);
  rig.sh(["git", "restore", "a.txt"], dir());
  const r = check();
  expect(r.code).toBe(1);
  expect(r.err).toContain("a.txt");
  expect(recorded()).toEqual([]);
  expect(check().err).toContain("没过");
});

/** hc wait 等一秒就到点，别的照旧 */
const canWait = () => rig.stub("hc", `if [ "$1" = wait ]; then sleep 1; echo '{"reason":"timeout"}'; exit 124; fi\n${rig.liveHc()}`);
const handIn = (sha: string, more: Record<string, unknown> = {}) => rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "succeeded", head_sha: sha, ...more }));
const reviewers = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("run") && l.includes("orch.role=reviewer")).length;
/** 放在后台跑的 orch wait */
function waiting(seconds: number) {
  const p = Bun.spawn([rig.orchPath, "wait", "r", "--timeout", String(seconds)], { cwd: rig.repo, env: rig.env, stdout: "pipe", stderr: "pipe" });
  return { end: async () => ({ code: await p.exited, out: await new Response(p.stdout).text() }) };
}

test("the review waits for a check that is still running, and gets its result", async () => {
  setup(slow());
  const sha = commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  handIn(sha);
  const w = waiting(12);
  await Bun.sleep(4000);
  expect(reviewers()).toBe(0);
  letGo();
  expect((await w.end()).out).toContain("自动起了评审");
  expect(reviewers()).toBe(1);
  expect(rig.hcCalls()).toContain("过了，不用重跑");
  expect(count()).toBe("1");
});

test("a worker that stopped to ask is heard at once, whatever is still running", async () => {
  setup(slow());
  const sha = commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  handIn(sha, { outcome: "blocked", questions: ["用哪个库"] });
  expect((await waiting(12).end()).out).toMatch(/要处理：\n.*A 的 implementer.*交了结果/);
});

test("a check on a commit that is no longer there is stopped before the review", async () => {
  setup(`echo $$ >> '${rig.root}/count'; while [ -d '${rig.root}' ] && [ ! -e '${rig.root}/go' ]; do sleep 0.1; done`);
  commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  const pid = rig.sh(["cat", `${rig.root}/count`]).out.trim();
  handIn(commit());
  expect((await waiting(8).end()).out).toContain("自动起了评审");
  expect(rig.sh(["kill", "-0", pid]).code).not.toBe(0);
  expect(rig.hcCalls()).not.toContain(RAN);
});

test("a review started by hand is held back while the check runs", async () => {
  setup(slow(), "plan");
  const sha = commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  handIn(sha);
  canWait();
  // 结果读过了，照拒绝时说的去等：真的等到它跑完，再起就行了
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  const held = reviewByHand(sha);
  expect(held.code).toBe(1);
  expect(held.err).toContain("orch check 还在");
  expect(rig.orch("wait", "r", "--timeout", "3").out).toMatch(/还在干：.*orch check/);
  const w = waiting(12);
  letGo();
  expect((await w.end()).out).toContain("没有在干活的");
  expect(reviewByHand(sha).err).toBe("");
  expect(rig.hcCalls()).toContain("过了，不用重跑");
});

test("a question left in a finished result is heard at once too", async () => {
  setup(slow());
  const sha = commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  handIn(sha, { questions: ["缓存留多久"] });
  expect((await waiting(12).end()).out).toMatch(/要处理：\n.*A 的 implementer.*交了结果/);
});

test("a worker that is gone is reported once, then its check is waited for", async () => {
  setup(slow());
  commit();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  rig.stub("hc", `if [ "$1" = wait ]; then sleep 1; echo '{"reason":"timeout"}'; exit 124; fi\nif [ "$1" = get ]; then echo '{"state":"finished","turn":1,"exit_code":1}'; exit 0; fi\n${rig.liveHc()}`);
  expect(rig.orch("wait", "r", "--timeout", "3").out).toContain("退出了，没交结果");
  const again = rig.orch("wait", "r", "--timeout", "3").out;
  expect(again).toMatch(/还在干：.*orch check/);
  expect(again).not.toContain("要处理：");
});

test("a check started where ps cannot be used is waited for all the same", async () => {
  setup(slow());
  const sha = commit();
  canWait();
  const first = start(noPs());
  await until(() => count() === "1");
  await first.kill();
  handIn(sha);
  const w = waiting(12);
  await Bun.sleep(4000);
  expect(reviewers()).toBe(0);
  letGo();
  expect((await w.end()).out).toContain("自动起了评审");
  expect(rig.hcCalls()).toContain("过了，不用重跑");
});

test("a check in a worktree the worker has left does not hold up the review", async () => {
  rig.put(".orch.toml", OWN);
  setup(slow());
  rig.sh(["git", "worktree", "add", "-q", "-b", "old", dir()]);
  commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  rig.sh(["git", "worktree", "add", "-q", "-b", "mine", dir2()]);
  rig.sh(["sh", "-c", "echo y > b.txt && git add b.txt && git commit -q -m w"], dir2());
  handIn(rig.sh(["git", "rev-parse", "HEAD"], dir2()).out.trim(), { branch: "mine" });
  expect((await waiting(8).end()).out).toContain("自动起了评审");
});

const noPs = (): Record<string, string> => {
  rig.sh(["sh", "-c", `mkdir '${rig.root}/nops' && printf '#!/bin/sh\\nexit 1\\n' > '${rig.root}/nops/ps' && chmod +x '${rig.root}/nops/ps'`]);
  return { PATH: `${rig.root}/nops:${rig.env.PATH}` };
};
const reviewByHand = (sha: string) => rig.orch("spawn", "r", "A", "reviewer", "--sha", sha, "--task-brief", BRIEF, "--brief", BRIEF);

test.each(["review", "verified"])("a task changed again after it was reviewed is waited for too (%s)", async (state) => {
  setup(slow(), "plan");
  const sha = commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  handIn(sha);
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  rig.put(".orch/r/units.tsv", rig.store("units.tsv").replace("\trunning\t", `\t${state}\t`));
  expect(rig.unit("A")?.state).toBe(state);
  expect(rig.orch("wait", "r", "--timeout", "3").out).toMatch(/还在干：.*orch check/);
});

test("the end of a check that was waited for is told, even while others are working", async () => {
  setup(slow(), "plan", '[[tasks]]\nid = "B"\ntitle = "x"\nrole = "implementer"\ndeps = []\nfiles = ["b/"]\nverify = "true"\n');
  const sha = commit();
  canWait();
  const first = start();
  await until(() => count() === "1");
  await first.kill();
  handIn(sha);
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  expect(rig.orch("spawn", "r", "B", "implementer", "--brief", BRIEF, "--title", "x").err).toBe("");
  const w = waiting(14);
  await Bun.sleep(2000);
  letGo();
  const { out } = await w.end();
  expect(out).toMatch(/A 的 orch check 已经结束/);
  expect(out).toMatch(/还在干：B/);
});

test("a check whose process cannot be told apart is never killed, and only waited for until its time is up", async () => {
  setup("true", "plan");
  const sha = commit();
  const other = Bun.spawn(["sleep", "60"]);
  const checking = { pid: other.pid, started: "", sha: "0".repeat(40), cmd: "true", dir: dir(), log: `${rig.repo}/.orch/r/results/A-check-1.log`, until: Date.now() + 4000 };
  rig.editRun((s) => {
    const tasks = s.tasks as Record<string, object>;
    return { ...s, tasks: { ...tasks, A: { ...tasks.A, checking } } };
  });
  handIn(sha);
  expect(reviewByHand(sha).err).toContain("orch check 还在");
  await Bun.sleep(4000);
  expect(reviewByHand(sha).err).toBe("");
  expect(other.exitCode).toBeNull();
  other.kill();
});

test("a check whose result somebody else has just recorded does not wait on, even without ps", async () => {
  setup(slow(), "plan");
  const sha = commit();
  const live = start(noPs());
  await until(() => count() === "1");
  handIn(sha);
  live.signal("SIGSTOP");
  letGo();
  await until(() => rig.store("results/A-check-1.log.end") !== "");
  expect(reviewByHand(sha).err).toBe("");
  live.signal("SIGCONT");
  const r = await Promise.race([live.end(), Bun.sleep(10_000)]);
  await live.kill();
  expect(r).toMatchObject({ code: 0 });
});
