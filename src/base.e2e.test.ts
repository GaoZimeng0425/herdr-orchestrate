import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { makeRig, type Rig } from "./testkit";

// 新任务的分支接在前面任务的代码上：依赖的、改同一批文件的，没合并也看得到。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/x.md";
let rig: Rig;

beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const task = (id: string, files: string, deps: string[] = []) => `[[tasks]]\nid = "${id}"\ntitle = "任务${id}"\nrole = "implementer"\ndeps = ${JSON.stringify(deps)}\nfiles = ["${files}"]\nverify = "true"\n`;
  // B 依赖 A；C 和 A 改同一批文件；E 依赖 A 和 D；F 谁也不靠
  rig.put(".orch/r/plan.toml", `goal = "g"\n${task("A", "src/a/")}${task("B", "src/b/", ["A"])}${task("C", "src/a/")}${task("D", "src/d/")}${task("E", "src/e/", ["A", "D"])}${task("F", "src/f/")}`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
});
afterEach(() => rig.dispose());

const dirOf = (id: string) => `${rig.root}/repo-${id}`;
const build = (id: string, ...more: string[]) => rig.orch("spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t", ...more);
const head = (dir: string) => rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
function commit(id: string, file: string, text = id): string {
  rig.sh(["sh", "-c", 'mkdir -p "$(dirname "$1")" && printf "%s\\n" "$2" > "$1" && git add -A && git commit -q -m v', "_", file, text], dirOf(id));
  return head(dirOf(id));
}
const review = (id: string, sha: string) => rig.orch("spawn", "r", id, "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF);
/** 起、改、评审通过 */
function finish(id: string, file: string, text = id): string {
  expect(build(id).err).toBe("");
  const sha = commit(id, file, text);
  expect(review(id, sha).err).toBe("");
  rig.put(`.orch/r/results/${id}-reviewer-1.json`, JSON.stringify({ task: id, role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }] }));
  expect(rig.orch("result", "r", id, "reviewer").err).toBe("");
  expect(rig.unit(id)?.state).toBe("verified");
  return sha;
}
const has = (id: string, file: string) => existsSync(`${dirOf(id)}/${file}`);

test("a task starts on the unmerged code it depends on", () => {
  const a = finish("A", "src/a/a.txt");
  expect(build("B").err).toBe("");
  expect(has("B", "src/a/a.txt")).toBe(true);
  expect(head(dirOf("B"))).toBe(a);
});

test("a task that changes the same files starts on the finished one", () => {
  finish("A", "src/a/a.txt");
  build("C");
  expect(has("C", "src/a/a.txt")).toBe(true);
});

test("a task that has nothing to do with the finished ones starts on the main line", () => {
  finish("A", "src/a/a.txt");
  build("F");
  expect(has("F", "src/a/a.txt")).toBe(false);
});

test("what was reviewed is taken, not what the branch got afterwards", () => {
  const a = finish("A", "src/a/a.txt");
  commit("A", "src/a/later.txt");
  build("B");
  expect(head(dirOf("B"))).toBe(a);
});

test("two finished branches are put together first", () => {
  finish("A", "src/a/a.txt");
  finish("D", "src/d/d.txt");
  expect(build("E").err).toBe("");
  expect(has("E", "src/a/a.txt")).toBe(true);
  expect(has("E", "src/d/d.txt")).toBe(true);
});

test("a merged task comes from the main line, together with one that is not merged yet", () => {
  finish("A", "src/a/a.txt");
  finish("D", "src/d/d.txt");
  rig.sh(["git", "merge", "-q", "--squash", "orch/r/A"]);
  rig.sh(["git", "commit", "-q", "-m", "A"]);
  expect(rig.orch("mark", "r", "A", "landed").code).toBe(0);
  expect(build("E").err).toBe("");
  expect(has("E", "src/a/a.txt")).toBe(true);
  expect(has("E", "src/d/d.txt")).toBe(true);
});

test("branches that do not fit together start nobody and leave nothing behind", () => {
  finish("A", "same.txt", "一");
  finish("D", "same.txt", "二");
  const runs = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("run")).length;
  const before = runs();
  const r = build("E");
  expect(r.code).toBe(1);
  expect(r.err).toContain("same.txt");
  expect(r.err).toContain("--base");
  expect(runs()).toBe(before);
  expect(existsSync(dirOf("E"))).toBe(false);
  expect(rig.sh(["git", "branch", "--list", "orch/r/E"]).out).toBe("");
  // 照提示带 --base 就能起，没带上的说出来
  const again = build("E", "--base", "orch/r/A");
  expect(again.code).toBe(0);
  expect(JSON.parse(again.out).missingUpstream).toEqual(["D"]);
});

test("a base that leaves out what the task depends on is pointed out", () => {
  finish("A", "src/a/a.txt");
  expect(JSON.parse(build("B", "--base", "main").out).missingUpstream).toEqual(["A"]);
});

test("a worker that did not come up leaves no branch behind to start from later", () => {
  finish("A", "src/a/a.txt");
  rig.stub("hc", `if [ "$1" = run ]; then exit 1; fi\n${rig.liveHc()}`);
  expect(build("B").code).toBe(1);
  rig.stub("hc", rig.liveHc());
  expect(existsSync(dirOf("B"))).toBe(false);
  expect(rig.sh(["git", "branch", "--list", "orch/r/B"]).out).toBe("");
});

test("a branch that was already there survives a worker that did not come up", () => {
  build("F");
  const f = commit("F", "src/f/f.txt");
  rig.stub("hc", `if [ "$1" = run ]; then exit 1; fi\n${rig.liveHc()}`);
  expect(build("F").code).toBe(1);
  expect(head(dirOf("F"))).toBe(f);
});

test("after a rebase the reviewer is not handed what others put on the main line", () => {
  build("F");
  commit("F", "src/f/f.txt");
  rig.sh(["sh", "-c", "echo z > z.txt && git add z.txt && git commit -q -m z"]);
  const main = head(rig.repo);
  rig.sh(["git", "rebase", "-q", "main"], dirOf("F"));
  const f = head(dirOf("F"));
  expect(review("F", f).err).toBe("");
  expect(rig.hcCalls()).toContain(`git diff ${main} ${f}`);
});

test("code the worker was told to merge in is not counted as its own", () => {
  finish("A", "same.txt", "一");
  const d = finish("D", "same.txt", "二");
  expect(build("E", "--base", "orch/r/A").code).toBe(0);
  rig.sh(["sh", "-c", `git merge -q ${d}; echo 三 > same.txt; git add -A; git commit -q -m merge`], dirOf("E"));
  const e = head(dirOf("E"));
  expect(review("E", e).err).toBe("");
  const told = rig.hcCalls();
  expect(told).toContain(`..${e} ^${d}`);
  expect(told).toMatch(/合进来的 D/);
});

test("the reviewer is told which changes belong to the task", () => {
  const a = finish("A", "src/a/a.txt");
  build("B");
  const b = commit("B", "src/b/b.txt");
  review("B", b);
  expect(rig.hcCalls()).toContain(`git diff ${a} ${b}`);
});

const START = "git log --oneline";

test("the reviewer can tell what this run brought in from what was there before it", () => {
  const start = head(rig.repo);
  const a = finish("A", "src/a/a.txt");
  build("B");
  const b = commit("B", "src/b/b.txt");
  // 再运行一次 init 不改起点：主线这时可能已经往前走了
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "later"]);
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const before = rig.hcCalls().length;
  expect(review("B", b).err).toBe("");
  const told = rig.hcCalls().slice(before);
  const list = `git log --oneline ${a} ^${start}`;
  expect(told).toContain(list);
  expect(told).toContain(START);
  // 给的命令真的只列出 A 的提交
  expect(rig.sh([...list.split(" "), "--format=%H"]).out.trim()).toBe(a);
});

test("code merged in from another task counts as brought in by this run", () => {
  const start = head(rig.repo);
  const a = finish("A", "same.txt", "一");
  const d = finish("D", "same.txt", "二");
  expect(build("E", "--base", "orch/r/A").code).toBe(0);
  rig.sh(["sh", "-c", `git merge -q ${d}; echo 三 > same.txt; git add -A; git commit -q -m merge`], dirOf("E"));
  expect(review("E", head(dirOf("E"))).err).toBe("");
  expect(rig.hcCalls()).toContain(`git log --oneline ${a} ${d} ^${start}`);
});

test("a run started before this was recorded is reviewed as before", () => {
  rig.editRun(({ start: _, ...s }) => s);
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const a = finish("A", "src/a/a.txt");
  build("B");
  const b = commit("B", "src/b/b.txt");
  expect(review("B", b).err).toBe("");
  expect(rig.hcCalls()).toContain(`git diff ${a} ${b}`);
  expect(rig.hcCalls()).not.toContain(START);
});

test("a commit hook that refuses the merge says so, instead of sending a worker to merge", () => {
  rig.sh(["sh", "-c", "printf '#!/bin/sh\\ngrep -q ^接上 \"$1\" && { echo 格式不对; exit 1; }; exit 0\\n' > .git/hooks/commit-msg && chmod +x .git/hooks/commit-msg"]);
  finish("A", "src/a/a.txt");
  finish("D", "src/d/d.txt");
  const r = build("E");
  expect(r.code).toBe(1);
  expect(r.err).toContain("merge_message");
  expect(r.err).not.toContain("让 worker 来合");
  expect(rig.sh(["git", "branch", "--list", "orch/r/E"]).out).toBe("");
  rig.put(".orch.toml", '[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[defaults]\nmerge_message = "chore: merge {task}"\n');
  expect(build("E").err).toBe("");
  expect(has("E", "src/d/d.txt")).toBe(true);
});

test("a conflict git has seen before is still a conflict, not the hook's fault", () => {
  finish("A", "same.txt", "一");
  finish("D", "same.txt", "二");
  for (const key of ["rerere.enabled", "rerere.autoupdate"]) rig.sh(["git", "config", key, "true"]);
  // 以前解过一次，git 记住了
  rig.sh(["sh", "-c", "git checkout -q -b try orch/r/A && { git merge orch/r/D; echo 合 > same.txt; git add -A; git commit -q -m t; git checkout -q main; }"]);
  const r = build("E");
  expect(r.code).toBe(1);
  expect(r.err).toContain("same.txt");
  expect(r.err).toContain("让 worker 来合");
  expect(r.err).not.toContain("merge_message");
});
