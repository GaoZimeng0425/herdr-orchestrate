import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { makeRig, ORCH, type Rig } from "./testkit";

// orch spawn 的闸门：并发上限、同一批文件、失败熔断。都走真实的命令，看起没起 worker。

setDefaultTimeout(60_000);

const BRIEF = ".orch/r/briefs/A-1.md";
const ROLES = "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n";
let rig: Rig;

const config = (defaults: string, rest = "") => rig.put(".orch.toml", `${ROLES}[defaults]\n${defaults}\n${rest}`);

beforeEach(() => {
  rig = makeRig();
  expect(rig.orch("init", "r", "--mode", "auto", "--design", "light").code).toBe(0);
  const task = (id: string, files: string) => `[[tasks]]\nid = "${id}"\ntitle = "任务${id}"\nrole = "implementer"\ndeps = []\nfiles = ["${files}"]\nverify = "true"\n`;
  // E 和 F 改同一批文件
  rig.put(".orch/r/plan.toml", `goal = "g"\n${["A", "B", "C", "D"].map((id) => task(id, `src/${id}/`)).join("")}${task("E", "src/same/")}${task("F", "src/same/")}`);
  rig.put(BRIEF, "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(rig.plan().code).toBe(0);
});
afterEach(() => rig.dispose());

const args = (id: string, ...more: string[]) => ["spawn", "r", id, "implementer", "--brief", BRIEF, "--title", "t", ...more];
const build = (id: string, ...more: string[]) => rig.orch(...args(id, ...more));
const started = () => rig.hcCalls().split("\n").filter((l) => l.startsWith("run")).length;
const state = (id: string) => rig.unit(id)?.state;
function commit(id: string): string {
  const dir = `${rig.root}/repo-${id}`;
  rig.sh(["git", "commit", "-q", "--allow-empty", "-m", "v"], dir);
  return rig.sh(["git", "rev-parse", "HEAD"], dir).out.trim();
}

const review = (id: string, sha: string, ...more: string[]) => rig.orch("spawn", "r", id, "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF, ...more);
function verdict(id: string, n: number, sha: string, over: Record<string, unknown> = {}) {
  rig.put(`.orch/r/results/${id}-reviewer-${n}.json`, JSON.stringify({ task: id, role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }], ...over }));
  return rig.orch("result", "r", id, "reviewer");
}
const major = { findings: [{ file: "a.ts", line: 1, severity: "major", summary: "没处理空值", evidence: "x" }] };
/** 另一台机器：同一台电脑上的另一个克隆 */
function far(defaults: string): string {
  const repo = `${rig.root}/far`;
  config(defaults, `[machines.m]\nrepo = "${repo}"\nspace = "s"\ncoordinator = "c"\nmax_parallel = 1\n`);
  rig.sh(["git", "clone", "-q", rig.repo, repo]);
  rig.stub("hc", `if [ "$1" = exec ]; then shift 6; exec "$@"; fi\n${rig.liveHc()}`);
  return repo;
}

test("a full house refuses a new task, but still lets a running one be reviewed", () => {
  config("max_parallel = 1");
  expect(build("A").code).toBe(0);
  const refused = build("B");
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("max_parallel");
  expect(refused.err).toContain("A（running）");
  expect(state("B")).toBe("ready");
  expect(started()).toBe(1);

  const sha = commit("A");
  expect(rig.orch("spawn", "r", "A", "reviewer", "--brief", BRIEF, "--sha", sha, "--task-brief", BRIEF).code).toBe(0);
  rig.put(".orch/r/results/A-reviewer-1.json", JSON.stringify({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [], coverage: [{ n: 1, status: "pass", evidence: "看过" }] }));
  expect(rig.orch("result", "r", "A", "reviewer").code).toBe(0);
  expect(state("A")).toBe("verified");
  expect(build("B").code).toBe(0);
});

test("commands started side by side share the limit", async () => {
  config("max_parallel = 2");
  const codes = await Promise.all(["A", "B", "C", "D"].map((id) => rig.orchAsync(...args(id))));
  expect(codes.filter((c) => c === 0)).toHaveLength(2);
  expect(started()).toBe(2);
});

test("commands started side by side do not both take the same files", async () => {
  const codes = await Promise.all(["E", "F"].map((id) => rig.orchAsync(...args(id))));
  expect(codes.sort()).toEqual([0, 1]);
  expect(started()).toBe(1);
});

test("the same worker asked for twice at once starts once", async () => {
  const codes = await Promise.all([1, 2].map(() => rig.orchAsync(...args("A"))));
  expect(codes.sort()).toEqual([0, 1]);
  expect(started()).toBe(1);
});

test("a spawn that died half way gives its place back", () => {
  config("max_parallel = 1");
  const dead = Bun.spawnSync(["true"]).pid;
  rig.editRun((s) => ({ ...s, starting: [{ task: "B", role: "implementer", pid: dead, at: Date.now() }] }));
  expect(build("A").code).toBe(0);
  expect(JSON.parse(rig.store("run.json")).starting).toEqual([]);
});

test("each machine has its own limit, and orch ready shows them apart", () => {
  config("max_parallel = 1", `[machines.m]\nrepo = "${rig.root}/far"\nspace = "s"\ncoordinator = "c"\nmax_parallel = 1\n`);
  rig.sh(["git", "clone", "-q", rig.repo, `${rig.root}/far`]);
  rig.stub("hc", `if [ "$1" = exec ]; then shift 6; exec "$@"; fi\n${rig.liveHc()}`);
  expect(build("A").code).toBe(0);
  expect(rig.orch("ready", "r").out).toContain("本机 1/1（满了）、m 0/1");
  // 两台的 worktree_dir 在测试里是同一个父目录，任务不同就不会撞
  expect(build("B", "--on", "m").code).toBe(0);
  const far = build("C", "--on", "m");
  expect(far.code).toBe(1);
  expect(far.err).toContain("B（running）");
  expect(far.err).not.toContain("A（running）");
  expect(build("C").code).toBe(1);
  expect(started()).toBe(2);
});

test("the last allowed failure stops the task until the user wants it again", () => {
  config("max_attempts = 2");
  expect(build("A").code).toBe(0);
  expect(build("A", "--retry").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("1");

  const refused = build("A", "--retry");
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("max_attempts");
  expect(refused.err).toContain("orch mark r A failed");
  expect(started()).toBe(2);

  expect(rig.orch("mark", "r", "A", "ready").code).toBe(1);
  expect(rig.orch("mark", "r", "A", "failed").code).toBe(0);
  // 不带 --retry 也绕不过去
  expect(build("A").err).toContain("orch mark r A ready");
  expect(started()).toBe(2);

  expect(rig.orch("mark", "r", "A", "ready").code).toBe(0);
  expect(rig.unit("A")).toMatchObject({ state: "ready", attempts: "0" });
  expect(build("A", "--retry").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("0");
});

const gone = (address: string) => rig.stub("hc", `[ "$1 $3" = "get ${address}" ] && exit 3\n${rig.liveHc()}`);

test("a worker that ended without a result counts as a failure, one cut off with its coordinator does not", () => {
  config("max_attempts = 3");
  build("A");
  gone("t91");
  expect(build("A").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("1");
  // 协调者换了终端，原来的 worker 跟着没了
  rig.stub("herdr-app", `[ "$1" = ls ] && echo '{"spaces":[{"id":"sp1","tabs":[{"id":"tb1","name":"x","terminals":[{"terminal":"t7","pane":"p1"}]}]}]}'; exit 0`);
  expect(rig.sh(["env", "HC_TERMINAL_ID=t7", rig.orchPath, "init", "r"]).err).toBe("");
  gone("t92");
  expect(build("A").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("1");
});

test("a reviewer that ended without a result is not the task's failure", () => {
  config("max_attempts = 1");
  build("A");
  const sha = commit("A");
  for (const n of [2, 3, 4]) {
    expect(review("A", sha).err).toBe("");
    // 起过的评审者都没了，实现者还在
    rig.stub("hc", `case "$1 $3" in ${Array.from({ length: n - 1 }, (_, i) => `"get t9${i + 2}"`).join("|")}) exit 3 ;; esac\n${rig.liveHc()}`);
  }
  expect(rig.unit("A")?.attempts).toBe("0");
});

test("one that is still there and is replaced on purpose does not count", () => {
  build("A");
  expect(build("A").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("0");
});

test("STOP keeps new workers from starting, except the one sent to fix the cause", () => {
  rig.put(".orch/r/standing.md", "STOP: 环境坏了\n1. 不 push\n");
  expect(build("A").err).toContain("STOP: 环境坏了");
  expect(rig.unit("A")?.state).toBe("ready");
  expect(rig.orch("ready", "r").out).toContain("STOP: 环境坏了");
  expect(build("A", "--despite-stop").code).toBe(0);
  rig.put(".orch/r/standing.md", "1. 不 push\n");
  expect(rig.orch("ready", "r").out).not.toContain("STOP");
});

test("a worker that reported failure counts even when nobody says --retry", () => {
  config("max_attempts = 2");
  expect(build("A").code).toBe(0);
  rig.put(".orch/r/results/A-implementer-1.json", JSON.stringify({ task: "A", role: "implementer", outcome: "failed" }));
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  expect(build("A").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("1");
  // 第二个还没报失败：不算
  expect(build("A").code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("1");
  rig.put(".orch/r/results/A-implementer-3.json", JSON.stringify({ task: "A", role: "implementer", outcome: "failed" }));
  expect(rig.orch("result", "r", "A", "implementer").code).toBe(0);
  expect(build("A").err).toContain("max_attempts");
});

test("a ledger from before the upgrade is not limited", () => {
  config("max_parallel = 1");
  rig.editRun(({ tracked: _, ...s }) => s);
  expect(build("A").code).toBe(0);
  rig.put(".orch/r/units.tsv", rig.store("units.tsv").replace("implementer\t\tready", "implementer\t\trunning"));
  expect(build("B").code).toBe(0);
  expect(JSON.parse(rig.store("run.json")).starting).toBeUndefined();
});

test("a reopened task gets a fresh set of review rounds", () => {
  config("max_review_rounds = 1");
  build("A");
  const v1 = commit("A");
  review("A", v1);
  expect(verdict("A", 1, v1, major).code).toBe(6);
  expect(review("A", v1)).toMatchObject({ code: 6, err: expect.stringContaining("[REVIEW_LIMIT]") });
  rig.orch("mark", "r", "A", "abandoned");
  rig.orch("mark", "r", "A", "ready");
  expect(build("A").code).toBe(0);
  const v2 = commit("A");
  expect(review("A", v2).code).toBe(0);
  expect(verdict("A", 2, v2).code).toBe(0);
  expect(state("A")).toBe("verified");
});

test("failures from before a reopen are not counted again", () => {
  build("A");
  const sha = commit("A");
  review("A", sha);
  verdict("A", 1, sha, { outcome: "failed" });
  rig.orch("mark", "r", "A", "failed");
  rig.orch("mark", "r", "A", "ready");
  expect(build("A").code).toBe(0);
  expect(review("A", sha).code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("0");
});

test("sending a verified task back to fixing says who is in the way", () => {
  config("max_parallel = 1");
  build("E");
  const sha = commit("E");
  review("E", sha);
  verdict("E", 1, sha);
  expect(build("F").code).toBe(0);
  const back = rig.orch("mark", "r", "E", "fixing");
  expect(back.code).toBe(0);
  expect(state("E")).toBe("fixing");
  expect(back.out).toContain("等 F 到 verified");
  expect(back.out).toContain("max_parallel");
});

test("a task reviewed on another machine keeps its place at home, and is fixed at home", () => {
  const repo = far("max_parallel = 1");
  build("A");
  const sha = commit("A");
  rig.sh(["git", "fetch", "-q", "origin", "orch/r/A"], repo);
  expect(review("A", sha, "--on", "m").code).toBe(0);
  expect(build("B").code).toBe(1);
  expect(build("B", "--on", "m").code).toBe(1);
  expect(verdict("A", 1, sha, major).code).toBe(0);
  // 要修了：m 的名额腾出来，修的人回实现者那台
  expect(build("B", "--on", "m").code).toBe(0);
  const fixer = build("A");
  expect(fixer.err).toBe("");
  expect(JSON.parse(fixer.out).machine).toBeNull();
});

/** 让起终端那一步停住，等 release 才往下走；最多停 10 秒，到点自己放行。reached 等到真有命令停在那里，等不到就是 false。 */
function holdStart() {
  const [reachedFile, releaseFile] = [`${rig.root}/reached`, `${rig.root}/release`];
  rig.stub("hc", `if [ "$1" = run ]; then
  touch '${reachedFile}'
  n=0; while [ ! -e '${releaseFile}' ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done
fi
${rig.liveHc()}`);
  return {
    reached: async () => {
      for (let i = 0; i < 400 && !existsSync(reachedFile); i++) await Bun.sleep(50);
      return existsSync(reachedFile);
    },
    release: () => writeFileSync(releaseFile, ""),
  };
}

test("a helper is not started twice at once, and its failures are not the task's", async () => {
  config("max_attempts = 2");
  build("A");
  build("A", "--retry");
  const ask = ["spawn", "r", "A", "explorer", "--brief", BRIEF];
  // 一起发出去不等于同时在跑：忙的机器上，后一个去看账本时前一个可能已经起完了，那就不算重复。所以让第一个停在半路
  const start = holdStart();
  const first = rig.orchAsync(...ask);
  expect(await start.reached()).toBe(true);
  expect(await Promise.all([rig.orchAsync(...ask), rig.orchAsync(...ask)])).toEqual([1, 1]);
  start.release();
  expect(await first).toBe(0);
  rig.put(".orch/r/results/A-explorer-1.json", JSON.stringify({ task: "A", role: "explorer", outcome: "failed" }));
  rig.orch("result", "r", "A", "explorer");
  expect(rig.orch(...ask).code).toBe(0);
  expect(rig.unit("A")?.attempts).toBe("1");
});

test("orch ready still counts an old ledger as one house", () => {
  far("max_parallel = 4");
  rig.editRun(({ tracked: _, ...s }) => s);
  expect(rig.orch("ready", "r").out).toContain("在跑 0 个，上限 4。");
});

test("of two tasks on the same files, the one sent back waits and the other goes on", () => {
  build("E");
  const e = commit("E");
  review("E", e);
  verdict("E", 1, e);
  build("F");
  expect(rig.orch("mark", "r", "E", "fixing").out).toContain("等 F 到 verified");
  const f = commit("F");
  review("F", f);
  expect(verdict("F", 1, f, major).out).not.toContain("先别发修复");
  expect(build("E").code).toBe(1);
  expect(build("F").code).toBe(0);
});

test("in a full house the one sent back waits and the other goes on", () => {
  config("max_parallel = 1");
  build("A");
  const a = commit("A");
  review("A", a);
  verdict("A", 1, a);
  build("B");
  expect(rig.orch("mark", "r", "A", "fixing").out).toContain("先别发修复");
  expect(build("A").code).toBe(1);
  const b = commit("B");
  expect(review("B", b).code).toBe(0);
  expect(verdict("B", 1, b, major).out).not.toContain("先别发修复");
  expect(build("B").code).toBe(0);
  const b2 = commit("B");
  review("B", b2);
  verdict("B", 2, b2);
  expect(state("B")).toBe("verified");
  expect(build("A").code).toBe(0);
});

test("after a reopen the implementer's machine is still known", () => {
  const repo = far("max_parallel = 1");
  build("A");
  const sha = commit("A");
  rig.sh(["git", "fetch", "-q", "origin", "orch/r/A"], repo);
  rig.orch("mark", "r", "A", "failed");
  rig.orch("mark", "r", "A", "ready");
  expect(review("A", sha, "--on", "m").code).toBe(0);
  expect(rig.orch("ready", "r").out).toContain("本机 1/1（满了）、m 1/1（满了）");
});

test("a task under way goes on when the one it was built on is sent back", () => {
  rig.put(".orch/r/plan.toml", rig.store("plan.toml").replace(/(id = "F"[\s\S]*?deps = )\[\]/, '$1["E"]'));
  expect(rig.plan().code).toBe(0);
  expect(build("F").err).toContain("等 E");
  build("E");
  const e = commit("E");
  review("E", e);
  verdict("E", 1, e);
  expect(build("F").code).toBe(0);
  expect(rig.orch("mark", "r", "E", "fixing").out).toContain("等 F 到 verified");
  const f = commit("F");
  expect(review("F", f).err).toBe("");
  verdict("F", 1, f);
  expect(state("F")).toBe("verified");
  expect(build("E").code).toBe(0);
});

test("a task waiting for a decision keeps its place, and says so", () => {
  config("max_parallel = 1");
  build("A");
  const sha = commit("A");
  review("A", sha);
  verdict("A", 1, sha, { verdict: "type-check-only" });
  expect(build("B").err).toContain("A（review，等确认）");
  expect(rig.orch("ready", "r").out).toContain("等确认的先处理，它们占着名额：A");
  expect(review("A", sha).code).toBe(0);
  expect(rig.orch("ready", "r").out).not.toContain("等确认");
});

test("a review that finds the other machine full can still run at home", () => {
  const repo = far("max_parallel = 1");
  build("A");
  const sha = commit("A");
  rig.sh(["git", "fetch", "-q", "origin", "orch/r/A"], repo);
  expect(build("B", "--on", "m").code).toBe(0);
  const away = review("A", sha, "--on", "m");
  expect(away.code).toBe(1);
  expect(away.err).toContain("去掉 --on");
  expect(review("A", sha).code).toBe(0);
});

test("a task sent back while another one is starting still comes after it", () => {
  build("E");
  const e = commit("E");
  review("E", e);
  verdict("E", 1, e);
  // F 的终端正在起的时候，E 被退回去修
  rig.stub("hc", `if [ "$1" = run ]; then ${ORCH} mark r E fixing > '${rig.root}/mark.out'; fi\n${rig.liveHc()}`);
  expect(build("F").code).toBe(0);
  rig.stub("hc", rig.liveHc());
  expect(state("E")).toBe("fixing");
  expect(build("E").err).toContain("等 F 到 verified");
  expect(build("F").code).toBe(0);
});
