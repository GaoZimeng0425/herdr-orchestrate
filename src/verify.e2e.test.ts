import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { makeRig, type Rig } from "./testkit";

// orch verify：做完的任务合到一起再验一次，再逐条核对整体验收标准。

setDefaultTimeout(90_000);

const BRIEF = ".orch/r/briefs/x.md";
const GOALS = '[[acceptance]]\nid = "G1"\ntext = "登录后能看到自己的名字"\ntasks = ["A", "B"]\n';
let rig: Rig;

const task = (id: string, verify: string, deps: string[] = []) => `[[tasks]]\nid = "${id}"\ntitle = "任务${id}"\nrole = "implementer"\ndeps = ${JSON.stringify(deps)}\nfiles = ["${id}/"]\nverify = ${JSON.stringify(verify)}\n`;
function plan(...parts: string[]): void {
  rig.put(".orch/r/plan.toml", `goal = "都做完"\n${parts.join("")}`);
  expect(rig.plan().err).toBe("");
}
function setup(mode = "auto"): void {
  expect(rig.orch("init", "r", "--mode", mode, "--design", "light").code).toBe(0);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
}
beforeEach(() => { rig = makeRig(); });
afterEach(() => rig.dispose());

/** 起、提交一个文件、评审通过 */
function finish(id: string, file = `${id}.txt`, text = id): string {
  const dir = `${rig.root}/repo-${id}`;
  expect(rig.orch("spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t").err).toBe("");
  rig.sh(["sh", "-c", 'printf "%s\\n" "$2" > "$1"; git add -A; git commit -q -m v', "_", file, text], dir);
  const sha = rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
  rig.orch("spawn", "r", id, "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
  verdict(id, 1, sha);
  expect(rig.unit(id)?.state).toBe("verified");
  return sha;
}
function verdict(id: string, n: number, sha: string, findings: object[] = []) {
  rig.put(`.orch/r/results/${id}-reviewer-${n}.json`, JSON.stringify({ task: id, role: "reviewer", outcome: "succeeded", verdict: "live-verified", head_sha: sha, findings, coverage: [{ n: 1, status: findings.length > 0 ? "fail" : "pass", evidence: "走了一遍" }] }));
  return rig.orch("result", "r", id, "reviewer");
}
const MAJOR = [{ file: "a", line: 0, severity: "major", summary: "看不到名字", evidence: "x" }];
const verify = () => rig.orch("verify", "r");
const whole = (run = "r") => `${rig.root}/repo-final-${run}`;
const finalSha = () => rig.sh(["git", "rev-parse", "orch/r/final"]).out.trim();
const reviewers = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("run") && l.includes("orch.task=final")).length;

test("finished tasks are put together, checked, and the goals go to a reviewer", () => {
  setup();
  plan(GOALS, task("A", "test -e B.txt"), task("B", `echo x >> '${rig.root}/count'`));
  finish("A");
  finish("B");
  // 主线后来进的也要在里面
  rig.sh(["sh", "-c", "echo m > m.txt && git add m.txt && git commit -q -m m"]);
  expect(rig.orch("ready", "r").out).toContain("orch verify r");
  const r = verify();
  expect(r.err).toBe("");
  for (const f of ["A.txt", "B.txt", "m.txt"]) expect(existsSync(`${whole()}/${f}`)).toBe(true);
  expect(reviewers()).toBe(1);
  expect(rig.hcCalls()).toContain("1. 登录后能看到自己的名字");
  expect(rig.unit("final")?.state).toBe("review");
  // 再运行一次：命令不重跑，评审不重起
  expect(verify().out).toContain("orch wait");
  expect(reviewers()).toBe(1);
  expect(rig.sh(["cat", `${rig.root}/count`]).out).toBe("x\n");
  expect(verdict("final", 1, finalSha()).err).toBe("");
  expect(rig.unit("final")?.state).toBe("verified");
  expect(verify().out).toContain("整体验证通过");
  expect(rig.orch("ready", "r").out).not.toContain("orch verify");
  // 主线又往前走了：验过的不算数
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  expect(rig.orch("ready", "r").out).toContain("orch verify r");
});

test("nothing is put together while a task is still open", () => {
  setup();
  plan(task("A", "true"), task("B", "true"));
  finish("A");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("B（ready）");
  expect(existsSync(whole())).toBe(false);
});

test("what only breaks together is found, and a fix task on top of both clears it", () => {
  setup();
  const two = [task("A", "test ! -e A.txt || test ! -e B.txt || test -e C.txt || { echo 撞了; exit 1; }"), task("B", "true")];
  plan(...two);
  finish("A");
  finish("B");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("撞了");
  expect(r.err).toContain("A 的 verify");
  expect(r.err).toContain("plan.toml");
  plan(...two, task("C", "true", ["A", "B"]));
  finish("C");
  const again = verify();
  expect(again.err).toBe("");
  expect(again.out).toContain("整体验证通过");
  expect(reviewers()).toBe(0);
});

test("tasks that do not fit together are named, and nothing is left behind", () => {
  setup();
  plan(task("A", "true"), task("B", "true"));
  finish("A", "same.txt", "一");
  finish("B", "same.txt", "二");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toMatch(/合不到一起[\s\S]*same\.txt/);
  expect(r.err).not.toContain("没有起 worker");
  expect(existsSync(whole())).toBe(false);
  expect(rig.sh(["git", "branch", "--list", "orch/r/final"]).out).toBe("");
});

test("a goal that does not hold is fixed by a new task, which is not kept waiting", () => {
  setup();
  rig.put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmax_parallel = 1\n");
  const two = [GOALS, task("A", "true"), task("B", "true")];
  plan(...two);
  finish("A");
  finish("B");
  verify();
  const r = verdict("final", 1, finalSha(), MAJOR);
  expect(r.code).toBe(0);
  expect(r.out).toContain("plan.toml");
  expect(r.out).not.toContain("orch fix");
  expect(rig.orch("fix", "r", "final").err).toContain("plan.toml");
  expect(verify().err).toContain("都没变");
  plan(...two, task("C", "true", ["A", "B"]));
  finish("C");
  expect(verify().err).toBe("");
  expect(reviewers()).toBe(2);
  verdict("final", 2, finalSha());
  expect(rig.unit("final")?.state).toBe("verified");
});

test("setup runs before the checks, and once", () => {
  setup();
  plan(`setup = "echo s >> made.txt"\n`, task("A", "test -e made.txt"));
  finish("A");
  expect(verify().err).toBe("");
  verify();
  expect(rig.sh(["cat", `${whole()}/made.txt`]).out).toBe("s\n");
});

test("at the plan level, and away from the coordinator's terminal, the reviewer is only suggested", () => {
  setup("plan");
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  expect(verify().out).toContain("orch spawn r final reviewer");
  rig.orch("mode", "r", "auto");
  const r = rig.sh(["env", "HC_TERMINAL_ID=t77", rig.orchPath, "verify", "r"]);
  expect(r.out).toContain("自己的终端");
  expect(reviewers()).toBe(0);
  expect(verify().out).toContain("已经起了评审");
  expect(reviewers()).toBe(1);
});

test("a final branch somebody worked on is not thrown away", () => {
  setup();
  plan(task("A", "true"));
  finish("A");
  verify();
  rig.sh(["sh", "-c", "echo mine > mine.txt && git add -A && git commit -q -m mine"], whole());
  const mine = finalSha();
  expect(verify().err).toContain("不动它");
  expect(finalSha()).toBe(mine);
});

test("a task that was given up is left out and said so", () => {
  setup();
  plan(task("A", "true"), task("B", "false"));
  finish("A");
  rig.orch("mark", "r", "B", "abandoned");
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).toContain("B（abandoned）");
});

test("cleaning up keeps the branch and what was checked, even when a check leaves files behind", () => {
  setup();
  plan(GOALS, task("A", "echo x > left.txt"), task("B", "true"));
  finish("A");
  finish("B");
  verify();
  const sha = finalSha();
  verdict("final", 1, sha);
  expect(rig.orch("clean", "r").code).toBe(0);
  expect(existsSync(whole())).toBe(false);
  expect(finalSha()).toBe(sha);
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).toContain("整体验证通过");
  expect(reviewers()).toBe(1);
});

test("changing a goal asks for it to be checked again", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  plan(GOALS, ...two);
  finish("A");
  finish("B");
  verify();
  verdict("final", 1, finalSha(), MAJOR);
  plan(GOALS.replace("自己的名字", "自己的头像"), ...two);
  expect(verify().err).toBe("");
  expect(reviewers()).toBe(2);
  verdict("final", 2, finalSha());
  expect(verify().out).toContain("整体验证通过");
  plan(GOALS.replace("自己的名字", "自己的生日"), ...two);
  expect(rig.orch("ready", "r").out).toContain("orch verify r");
  expect(verify().out).toContain("已经起了评审");
});

test("a verdict on earlier code does not carry over", () => {
  setup("plan");
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  verify();
  const brief = `${rig.repo}/.orch/r/briefs/final-1.md`;
  rig.orch("spawn", "r", "final", "reviewer", "--sha", finalSha(), "--task-brief", brief, "--brief", brief, "--title", "整体验证");
  verdict("final", 1, finalSha());
  expect(verify().out).toContain("整体验证通过");
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  const r = verify();
  expect(r.out).toContain("orch spawn r final reviewer");
  expect(r.out).not.toContain("整体验证通过");
  expect(rig.orch("ready", "r").out).toContain("orch verify r");
});

test("what somebody changed in the directory neither counts nor gets lost", () => {
  setup();
  plan(task("A", "test -e fixed.txt"));
  finish("A");
  expect(verify().code).toBe(1);
  rig.sh(["sh", "-c", "echo x > fixed.txt"], whole());
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("fixed.txt");
  // 主线往前走了要重新合，也不能把它删了
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  expect(verify().code).toBe(1);
  expect(existsSync(`${whole()}/fixed.txt`)).toBe(true);
  expect(rig.orch("clean", "r").code).toBe(1);
  // 提交到别的分支上也一样
  rig.sh(["sh", "-c", "git checkout -q -b mine && git add -A && git commit -q -m f"], whole());
  expect(verify().err).toContain("mine");
  expect(existsSync(`${whole()}/fixed.txt`)).toBe(true);
});

test("a task that is only in the plan, or only in the table, is not passed over", () => {
  setup();
  const a = task("A", "true");
  plan(a);
  finish("A");
  rig.put(".orch/r/plan.toml", `goal = "都做完"\n${a}${task("B", "true")}`);
  expect(verify().err).toContain("orch plan r");
  expect(rig.orch("ready", "r").out).toContain("还没登记");
  plan(a, task("B", "true"));
  finish("B");
  plan(a);
  expect(verify().err).toContain("B 不在计划里");
});

test("a landed task whose code has not been pulled is put in and said so; a squashed one is recognised", () => {
  setup();
  plan(task("A", "test -e A.txt"), task("B", "true"));
  const a = finish("A");
  finish("B");
  rig.orch("mark", "r", "A", "landed");
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).toContain("git pull");
  expect(existsSync(`${whole()}/A.txt`)).toBe(true);
  rig.sh(["sh", "-c", `git merge -q --squash ${a} && git commit -q -m squash`]);
  const again = verify();
  expect(again.err).toBe("");
  expect(again.out).not.toContain("注意");
});

test("when it is the main line that does not fit, the fix task is told to take it in first", () => {
  setup();
  const a = task("A", "true");
  plan(a);
  finish("A", "same.txt", "一");
  rig.sh(["sh", "-c", "echo 主 > same.txt && git add same.txt && git commit -q -m m"]);
  const main = rig.sh(["git", "rev-parse", "--short=12", "HEAD"]).out.trim();
  const r = verify();
  expect(r.err).toContain(`先合并主线的 ${main}`);
  expect(r.err).toContain("squash");
  // 照着做，下一次就合得上
  plan(a, task("C", "true", ["A"]));
  rig.orch("spawn", "r", "C", "implementer", "--brief", BRIEF, "--title", "t");
  const dir = `${rig.root}/repo-C`;
  rig.sh(["sh", "-c", `git merge ${main} >/dev/null; echo 合 > same.txt; git add -A; git commit -q -m c`], dir);
  const sha = rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
  rig.orch("spawn", "r", "C", "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
  verdict("C", 1, sha);
  expect(verify().out).toContain("整体验证通过");
});

test("two runs in one repository do not share a directory", () => {
  setup();
  plan(task("A", "true"));
  finish("A");
  verify();
  expect(whole("r2")).not.toBe(whole());
  expect(existsSync(whole())).toBe(true);
  // 实现者的目录没了，要单独检出；那个位置上已经有别的提交：不照它评
  rig.sh(["git", "worktree", "remove", "--force", `${rig.root}/repo-A`]);
  rig.sh(["git", "worktree", "add", "-q", "--detach", `${rig.root}/repo-A-reviewer-2`, "main"]);
  const sha = rig.sh(["git", "rev-parse", "orch/r/A"]).out.trim();
  const r = rig.orch("spawn", "r", "A", "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
  expect(r.err).toContain("不是要评的提交");
});

test("the main line moving on does not use up the review rounds", () => {
  setup();
  rig.put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmax_review_rounds = 2\n");
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  for (const n of [1, 2, 3]) {
    rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
    expect(verify().err).toBe("");
    verdict("final", n, finalSha());
  }
  expect(verify().out).toContain("整体验证通过");
  // 连着说要修才算
  for (const n of [4, 5]) {
    rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
    verify();
    verdict("final", n, finalSha(), MAJOR);
  }
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  expect(verify().err).toContain("连着 2 次");
  rig.orch("mark", "r", "final", "failed");
  rig.orch("mark", "r", "final", "ready");
  expect(verify().out).toContain("已经起了评审");
});

test("one at a time, and an interrupted merge is picked up", () => {
  setup();
  plan(task("A", "true"));
  finish("A");
  verify();
  rig.editRun((s) => ({ ...s, verifying: { pid: process.pid, started: rig.sh(["env", "LC_ALL=C", "TZ=UTC", "ps", "-o", "lstart=", "-p", String(process.pid)]).out.trim() } }));
  expect(verify().err).toContain("正在跑");
  expect(rig.orch("clean", "r").code).toBe(1);
  // 进程号给了别的程序：不算还在跑
  rig.editRun((s) => ({ ...s, verifying: { pid: process.pid, started: "很久以前" }, final: { ...(s.final as object), sha: "", merging: true, passed: [] } }));
  expect(verify().out).toContain("整体验证通过");
});

test("changing setup runs everything again", () => {
  setup();
  plan(task("A", "test ! -e bad.txt"));
  finish("A");
  expect(verify().err).toBe("");
  plan('setup = "touch bad.txt"\n', task("A", "test ! -e bad.txt"));
  expect(verify().code).toBe(1);
});

test("a conflict does not turn the whole check into an ordinary task", () => {
  setup();
  rig.put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmax_parallel = 1\n");
  const two = [GOALS, task("A", "true"), task("B", "true")];
  plan(...two);
  finish("A", "same.txt", "一");
  finish("B");
  verify();
  verdict("final", 1, finalSha(), MAJOR);
  rig.sh(["sh", "-c", "echo 主 > same.txt && git add same.txt && git commit -q -m m"]);
  expect(verify().err).toContain("合不到一起");
  expect(rig.orch("fix", "r", "final").err).toContain("plan.toml");
  expect(rig.orch("mark", "r", "final", "abandoned").code).toBe(1);
  plan(...two, task("C", "true", ["A", "B"]));
  expect(rig.orch("spawn", "r", "C", "implementer", "--brief", BRIEF, "--title", "t").err).toBe("");
});

test("what a later landed task took out is not put back", () => {
  setup();
  plan(task("A", "true"), task("B", "test ! -e old.txt", ["A"]));
  finish("A", "old.txt", "一\n二\n三");
  expect(rig.orch("spawn", "r", "B", "implementer", "--brief", BRIEF, "--title", "t").err).toBe("");
  const dir = `${rig.root}/repo-B`;
  rig.sh(["sh", "-c", "git mv old.txt new.txt && git commit -q -m b"], dir);
  const b = rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
  rig.orch("spawn", "r", "B", "reviewer", "--brief", BRIEF, "--sha", b, "--task-brief", BRIEF);
  verdict("B", 1, b);
  const a = rig.sh(["git", "rev-parse", "orch/r/A"]).out.trim();
  for (const sha of [a, b]) rig.sh(["sh", "-c", `git merge -q --squash ${sha}; git rm -q --cached --ignore-unmatch gone; [ ${sha} = ${b} ] && git read-tree -u --reset ${b}; git commit -q -m squash`]);
  expect(existsSync(`${rig.repo}/old.txt`)).toBe(false);
  for (const id of ["A", "B"]) rig.orch("mark", "r", id, "landed");
  const r = verify();
  expect(r.err).toBe("");
  expect(existsSync(`${whole()}/old.txt`)).toBe(false);
  expect(existsSync(`${whole()}/new.txt`)).toBe(true);
});

test("what the main line itself took out after a squash is not put back", () => {
  setup();
  plan(task("A", "true"), task("B", "true"));
  const a = finish("A", "old.txt", "一");
  finish("B");
  rig.sh(["sh", "-c", `git merge -q --squash ${a} && git commit -q -m squash && git rm -q old.txt && git commit -q -m drop`]);
  rig.orch("mark", "r", "A", "landed");
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).not.toContain("注意");
  expect(existsSync(`${whole()}/old.txt`)).toBe(false);
});

test("a landed task that was not pulled is put in even when the main line touched the same file", () => {
  setup();
  rig.sh(["sh", "-c", "seq 1 20 > routes && git add routes && git commit -q -m r"]);
  plan(task("A", "true"), task("B", "true"));
  finish("A", "routes", ["一", ...Array.from({ length: 19 }, (_, i) => i + 2)].join("\n"));
  finish("B");
  rig.sh(["sh", "-c", "sed -i.bak 's/^20$/二十/' routes && rm routes.bak && git commit -qam m"]);
  rig.orch("mark", "r", "A", "landed");
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).toContain("git pull");
  const routes = rig.sh(["cat", `${whole()}/routes`]).out;
  expect(routes).toContain("一\n");
  expect(routes).toContain("二十");
  // 看不出来的（合不拢）只提醒，通过的那句和 ready 都带着
  rig.sh(["sh", "-c", "sed -i.bak 's/^1$/壹/' routes && rm routes.bak && git commit -qam m2"]);
  expect(verify().out).toContain("还要自己核对");
  expect(rig.orch("ready", "r").out).toContain("自己核对");
});

test("a directory reached through a link works more than once", () => {
  setup();
  rig.sh(["sh", "-c", `mkdir '${rig.root}/real' && ln -s '${rig.root}/real' '${rig.root}/link'`]);
  rig.put(".orch.toml", `[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nworktree_dir = "../link/{repo}-{task}"\n`);
  plan(task("A", "true"));
  rig.orch("spawn", "r", "A", "implementer", "--brief", BRIEF, "--title", "t");
  const dir = `${rig.root}/real/repo-A`;
  rig.sh(["sh", "-c", "echo a > a.txt && git add -A && git commit -q -m a"], dir);
  const sha = rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
  rig.orch("spawn", "r", "A", "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
  verdict("A", 1, sha);
  expect(verify().err).toBe("");
  expect(verify().err).toBe("");
});

test("the main line moving while the checks run does not end in a pass", () => {
  setup();
  plan(task("A", `git -C '${rig.repo}' commit -q --allow-empty -m n`));
  finish("A");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("再运行一次");
});

test("a file a command had changed and somebody changed again is noticed", () => {
  setup();
  rig.sh(["sh", "-c", "echo base > conf && git add conf && git commit -q -m c"]);
  plan('setup = "echo setup >> conf"\n', task("A", "grep -q fixed conf"));
  finish("A");
  expect(verify().code).toBe(1);
  rig.sh(["sh", "-c", "echo fixed >> conf"], whole());
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("conf");
  expect(rig.orch("clean", "r").code).toBe(1);
  expect(rig.sh(["cat", `${whole()}/conf`]).out).toContain("fixed");
  // 把命令改的还原回去也一样：从头跑一遍并不是这个样子
  rig.sh(["git", "checkout", "-q", "conf"], whole());
  expect(verify().err).toContain("conf");
});

test("a landed task that does not fit and was not pulled says to pull first", () => {
  setup();
  plan(task("A", "true"), task("B", "true"));
  finish("A", "same.txt", "一");
  finish("B", "same.txt", "二");
  rig.orch("mark", "r", "A", "landed");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("git pull");
});

test("only the current check can be accepted, and one that was closed is started again", () => {
  setup();
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  verify();
  verdict("final", 1, finalSha());
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  verify();
  expect(rig.orch("accept", "r", "final", "--reason", "看过了").code).toBe(1);
  expect(verify().out).toContain("orch wait");
  verdict("final", 2, finalSha(), MAJOR);
  expect(rig.orch("accept", "r", "final", "--reason", "误报").err).toBe("");
  expect(verify().out).toContain("整体验证通过");
});

test("a task reopened while the checks run does not end in a pass", () => {
  setup();
  plan(task("A", `cd '${rig.repo}' && '${rig.orchPath}' mark r A fixing`), task("B", "true"));
  finish("A");
  finish("B");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.out).not.toContain("整体验证通过");
});

test("the branch being open somewhere else is said so", () => {
  setup();
  plan(task("A", "true"));
  finish("A");
  verify();
  rig.orch("clean", "r");
  rig.sh(["git", "worktree", "add", "-q", `${rig.root}/look`, "orch/r/final"]);
  expect(verify().err).toContain("/look");
});

test("the whole check cannot be marked as landed or dropped", () => {
  setup();
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  verify();
  verdict("final", 1, finalSha());
  expect(rig.orch("mark", "r", "final", "landed").err).toContain("整体验证");
});

test("an old ledger is refused, and final is not a name for a task", () => {
  setup();
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("final", "true")}`);
  expect(rig.plan().err).toContain("orch verify");
  plan(task("A", "true"));
  rig.editRun(({ tracked: _, ...s }) => s);
  expect(verify().err).toContain("升级前");
});

test("the reviewer of the whole is also shown what has already been merged", () => {
  setup();
  const start = rig.sh(["git", "rev-parse", "HEAD"]).out.trim();
  plan(GOALS, task("A", "true"), task("B", "true"));
  for (const id of ["A", "B"]) {
    finish(id);
    rig.sh(["git", "merge", "-q", "--no-edit", `orch/r/${id}`]);
    expect(rig.orch("mark", "r", id, "landed").code).toBe(0);
  }
  expect(verify().err).toBe("");
  expect(reviewers()).toBe(1);
  expect(rig.hcCalls()).toContain(`git diff ${start} ${finalSha()}`);
});

test("one command for the whole replaces the ones of the tasks, and what it leaves out is said", () => {
  setup();
  const count = (name: string) => `echo x >> '${rig.root}/${name}'`;
  plan(`verify = ${JSON.stringify(`test -e A.txt && test -e B.txt && ${count("whole")}`)}\n`, GOALS, task("A", count("a")), task("B", count("b")));
  finish("A");
  finish("B");
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).toContain("A、B 自己的没有单独重跑");
  expect(rig.sh(["cat", `${rig.root}/whole`]).out).toBe("x\n");
  for (const name of ["a", "b"]) expect(existsSync(`${rig.root}/${name}`)).toBe(false);
  expect(rig.store("briefs/final-1.md")).toContain(`B 自己的这条没有单独重跑，总的没盖住才补跑：${count("b")}`);
  verdict("final", 1, finalSha());
  expect(verify().out).toContain("整体验证通过");
  // 换了总命令，之前跑过的就不够了
  plan('verify = "false"\n', GOALS, task("A", count("a")), task("B", count("b")));
  expect(rig.orch("ready", "r").out).toContain("orch verify r");
  expect(verify().err).toContain("计划里总的 verify");
});

test("the last reviewer is told what has been run and reviewed already, and where to read it", () => {
  setup();
  plan(GOALS, task("A", "echo 跑过了"), task("B", "true"));
  const a = finish("A");
  finish("B");
  rig.orch("accept", "r", "B", "--reason", "看过了");
  expect(verify().err).toBe("");
  const brief = rig.store("briefs/final-1.md");
  expect(brief).toContain(whole());
  expect(brief).toContain(`评审过的提交 ${a}，评审结果 ${rig.repo}/.orch/r/results/A-reviewer-1.json`);
  // 协调者确认过的，也找得到评它的那一份，理由一起带上
  expect(brief).toMatch(/results\/B-reviewer-1\.json。协调者确认通过.*：看过了/);
  const log = brief.match(/输出在 (\S+\.log)：echo 跑过了/)?.[1] ?? "";
  expect(rig.sh(["cat", log]).out).toBe("跑过了\n");
});

test("the directory is left alone while somebody reviews in it", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  plan(GOALS, ...two);
  finish("A");
  finish("B");
  verify();
  const sha = finalSha();
  // 主线往前走了要重新合；标准改了要另起一个评审；多了没跑过的命令要在里面跑：都得等
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  expect(verify().err).toContain("里评审");
  expect(finalSha()).toBe(sha);
  expect(rig.sh(["git", "rev-parse", "HEAD"], whole()).out.trim()).toBe(sha);
  // 它跑测试留下了文件：也是等它，不叫人把目录删了
  rig.sh(["touch", "left"], whole());
  expect(verify().err).toContain("里评审");
  expect(verify().err).not.toContain("worktree remove");
  rig.sh(["rm", "left"], whole());
  rig.sh(["git", "reset", "-q", "--soft", "HEAD~1"]);
  plan(GOALS.replace("自己的名字", "自己的头像"), ...two);
  expect(verify().err).toContain("里评审");
  plan(`verify = "echo x > '${rig.root}/ran'"\n`, GOALS, ...two);
  expect(verify().err).toContain("里评审");
  expect(existsSync(`${rig.root}/ran`)).toBe(false);
  expect(reviewers()).toBe(1);
  // 它交了、读过了，就接着来
  verdict("final", 1, sha);
  expect(verify().err).toBe("");
  expect(existsSync(`${rig.root}/ran`)).toBe(true);
});

test.each(["none", "detached"])("a reviewer that works from somewhere else (%s) also keeps the directory in place", (where) => {
  setup();
  rig.put(".orch.toml", `[implementer]\nskills = []\n[reviewer]\nskills = []\nworktree = "${where}"\n[explorer]\nskills = []\n`);
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  expect(verify().err).toBe("");
  const sha = finalSha();
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "n"]);
  expect(verify().err).toContain("里评审");
  expect(finalSha()).toBe(sha);
});

test("what the project keeps for its own programs does not reach the checks", () => {
  setup();
  rig.put(".env", "LEAKED=1\n");
  rig.put("bunfig.toml", 'preload = ["./not-there.ts"]\n');
  rig.sh(["sh", "-c", "git add -f .env bunfig.toml && git commit -q -m conf"]);
  plan(task("A", 'test -z "$LEAKED"'));
  finish("A");
  const r = verify();
  expect(r.err).toBe("");
  expect(r.out).toContain("整体验证通过");
});

test("a commit hook that refuses the merge is not taken for a conflict, and the message can be changed", () => {
  setup();
  rig.sh(["sh", "-c", "printf '#!/bin/sh\\ngrep -q ^接上 \"$1\" && { echo 格式不对; exit 1; }; exit 0\\n' > .git/hooks/commit-msg && chmod +x .git/hooks/commit-msg"]);
  plan(task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  const r = verify();
  expect(r.code).toBe(1);
  expect(r.err).toContain("格式不对");
  expect(r.err).toContain("merge_message");
  expect(r.err).not.toContain("合不到一起");
  expect(existsSync(whole())).toBe(false);
  rig.put(".orch.toml", '[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmerge_message = "chore({run}): merge {task}"\n');
  expect(verify().err).toBe("");
  expect(rig.sh(["git", "log", "-1", "--format=%s", "orch/r/final"]).out).toBe("chore(r): merge B\n");
});

test("a last reviewer that keeps leaving without a verdict is not started forever", () => {
  setup();
  rig.put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmax_attempts = 2\n");
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  expect(verify().err).toBe("");
  const leave = () => { rig.sh(["touch", `${rig.root}/gone`]); };
  // 刚起来的要就绪才发得出任务：起的那一刻还在
  rig.stub("hc", `case "$1" in run) rm -f '${rig.root}/gone';; get) [ -e '${rig.root}/gone' ] && { echo '{"state":"finished"}'; exit 0; };; esac\n${rig.liveHc()}`);
  leave();
  expect(verify().err).toBe("");
  expect(reviewers()).toBe(2);
  leave();
  expect(verify().err).toContain("max_attempts");
  expect(reviewers()).toBe(2);
});

test("the last reviewer's brief follows a changed total verify", () => {
  setup("plan");
  plan(GOALS, task("A", "echo 单独的甲"), task("B", "echo 单独的乙"));
  finish("A");
  finish("B");
  expect(verify().err).toBe("");
  expect(rig.store("briefs/final-1.md")).toContain("不用重跑，输出在");
  plan('verify = "echo 总的"\n', GOALS, task("A", "echo 单独的甲"), task("B", "echo 单独的乙"));
  expect(verify().err).toBe("");
  const brief = rig.store("briefs/final-1.md");
  expect(brief).toMatch(/不用重跑，输出在 \S+：echo 总的/);
  expect(brief).toContain("A 自己的这条没有单独重跑");
});

test("a plan whose tasks each bring their own verify is told it could have a total one", () => {
  setup();
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A", "bun test a")}${task("B", "bun test a b")}`);
  expect(rig.plan().out).toContain("总的 verify");
  rig.put(".orch/r/plan.toml", `goal = "g"\nverify = "bun test"\n${task("A", "bun test a")}${task("B", "bun test a b")}`);
  expect(rig.plan().out).not.toContain("总的 verify");
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A", "bun test")}${task("B", "bun test")}`);
  expect(rig.plan().out).not.toContain("总的 verify");
});

test("after the first overall review, the next one only looks at what changed since", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  plan(GOALS, ...two);
  finish("A");
  finish("B");
  expect(verify().err).toBe("");
  expect(rig.store("briefs/final-1.md")).not.toContain("上次整体评审");
  const first = finalSha();
  // 说要修：修好以后的那次，知道上次评到哪、报了什么
  verdict("final", 1, first, MAJOR);
  plan(GOALS, ...two, task("C", "true", ["A", "B"]));
  finish("C");
  expect(verify().err).toBe("");
  const second = finalSha();
  const brief = rig.store("briefs/final-2.md");
  expect(brief).toContain(`${rig.repo}/.orch/r/results/final-reviewer-1.json`);
  expect(brief).toContain(`git diff ${first} ${second}`);
  expect(rig.sh(["git", "diff", "--name-only", first, second]).out).toBe("C.txt\n");
  // 通过以后主线又往前走：接着上次的，不从第一次算起
  verdict("final", 2, second);
  rig.sh(["sh", "-c", "echo m > m.txt && git add m.txt && git commit -q -m m"]);
  expect(verify().err).toBe("");
  const third = rig.store("briefs/final-3.md");
  expect(third).toContain("results/final-reviewer-2.json");
  expect(third).toContain(`git diff ${second} ${finalSha()}`);
  expect(third).not.toContain("results/final-reviewer-1.json");
});

test("a changed goal on the same code sends only the goals that changed back to be checked", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  plan(GOALS, ...two);
  finish("A");
  finish("B");
  verify();
  verdict("final", 1, finalSha());
  plan(GOALS, '[[acceptance]]\nid = "G2"\ntext = "退出后看不到"\ntasks = ["A"]\n', ...two);
  expect(verify().err).toBe("");
  const brief = rig.store("briefs/final-2.md");
  expect(brief).toContain("results/final-reviewer-1.json");
  expect(brief).toContain("代码没变");
});

test("goals are matched with last time's by what they say, not by their number", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  const goal = (id: string, text: string) => `[[acceptance]]\nid = "${id}"\ntext = "${text}"\ntasks = ["A"]\n`;
  plan(goal("G1", "能登录"), goal("G2", "能退出"), ...two);
  finish("A");
  finish("B");
  verify();
  rig.put(".orch/r/results/final-reviewer-1.json", JSON.stringify({ task: "final", role: "reviewer", outcome: "succeeded", verdict: "live-verified", head_sha: finalSha(), findings: [], coverage: [1, 2].map((n) => ({ n, status: "pass", evidence: "走了一遍" })) }));
  rig.orch("result", "r", "final", "reviewer");
  plan(goal("G1", "能登录"), goal("G3", "记住我"), goal("G2", "能退出"), ...two);
  expect(verify().err).toBe("");
  const brief = rig.store("briefs/final-2.md");
  expect(brief).toContain("第 1 条就是上次的第 1 条，第 3 条就是上次的第 2 条");
  expect(brief).toMatch(/上次没有、或者改过文字的：第 2 条/);
});

test("where nobody wrote down what the goals said last time, the reviewer is told to go by the text", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  plan(GOALS, ...two);
  finish("A");
  finish("B");
  verify();
  verdict("final", 1, finalSha());
  rig.editRun((s) => {
    const tasks = s.tasks as Record<string, { workers: Record<string, unknown>[] }>;
    return { ...s, tasks: { ...tasks, final: { ...tasks.final, workers: tasks.final!.workers.map(({ acceptance: _, ...w }) => w) } } };
  });
  plan(GOALS, '[[acceptance]]\nid = "G2"\ntext = "退出后看不到"\ntasks = ["A"]\n', ...two);
  expect(verify().err).toBe("");
  expect(rig.store("briefs/final-2.md")).toContain("按文字对，编号可能变了");
  expect(rig.store("briefs/final-2.md")).not.toContain("就是上次的第");
});

test("what stops the overall review is reported under its own name", () => {
  setup();
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  rig.put(".orch/r/standing.md", `STOP: 登录坏了\n${rig.store("standing.md")}`);
  expect(verify().err).toStartWith("orch verify: [STOPPED] ");
});

test("a setup that fails is not taken for a red test", () => {
  setup();
  rig.put(".orch/r/plan.toml", `goal = "都做完"\nsetup = "exit 4"\n${task("A", "true")}${task("B", "true")}`);
  expect(rig.plan().err).toBe("");
  finish("A");
  finish("B");
  expect(verify().err).toStartWith("orch verify: [SETUP_FAILED] ");
});

test("a review that was blocked is not pointed at as the last one, even on the same commit", () => {
  setup();
  const two = [task("A", "true"), task("B", "true")];
  plan(GOALS, ...two);
  finish("A");
  finish("B");
  verify();
  verdict("final", 1, finalSha());
  plan(GOALS, '[[acceptance]]\nid = "G2"\ntext = "退出后看不到"\ntasks = ["A"]\n', ...two);
  verify();
  rig.put(".orch/r/results/final-reviewer-2.json", JSON.stringify({ task: "final", role: "reviewer", outcome: "succeeded", verdict: "verifier-blocked", head_sha: finalSha(), findings: [], coverage: [1, 2].map((n) => ({ n, status: "unverifiable", reason: "没有设备" })) }));
  rig.orch("result", "r", "final", "reviewer");
  expect(rig.ledger().at(-1)?.conclusion).toBe("blocked");
  expect(verify().err).toBe("");
  const brief = rig.store("briefs/final-3.md");
  expect(brief).toContain("results/final-reviewer-1.json");
  expect(brief).not.toContain("results/final-reviewer-2.json");
});

test("an overall review that never got to judge is not leaned on", () => {
  setup();
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  verify();
  rig.put(".orch/r/results/final-reviewer-1.json", JSON.stringify({ task: "final", role: "reviewer", outcome: "succeeded", verdict: "verifier-blocked", head_sha: finalSha(), findings: [], coverage: [{ n: 1, status: "unverifiable", reason: "没有设备" }] }));
  rig.orch("result", "r", "final", "reviewer");
  expect(rig.ledger().at(-1)?.conclusion).toBe("blocked");
  expect(verify().err).toBe("");
  expect(rig.store("briefs/final-2.md")).toContain("ACCEPTANCE");
  expect(rig.store("briefs/final-2.md")).not.toContain("上次整体评审");
});

test("a last reviewer that is blocked by the environment again and again is not started forever", () => {
  setup();
  rig.put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmax_attempts = 2\n");
  plan(GOALS, task("A", "true"), task("B", "true"));
  finish("A");
  finish("B");
  const blocked = (n: number) => {
    rig.put(`.orch/r/results/final-reviewer-${n}.json`, JSON.stringify({ task: "final", role: "reviewer", outcome: "succeeded", verdict: "verifier-blocked", head_sha: finalSha(), findings: [], coverage: [{ n: 1, status: "unverifiable", reason: "没有设备" }] }));
    rig.orch("result", "r", "final", "reviewer");
  };
  expect(verify().err).toBe("");
  blocked(1);
  expect(verify().err).toBe("");
  blocked(2);
  expect(verify().err).toContain("max_attempts");
  expect(reviewers()).toBe(2);
  // 用户说接着来：重新数
  expect(rig.orch("mark", "r", "final", "failed").code).toBe(0);
  expect(rig.orch("mark", "r", "final", "ready").code).toBe(0);
  expect(verify().err).toBe("");
  expect(reviewers()).toBe(3);
});
