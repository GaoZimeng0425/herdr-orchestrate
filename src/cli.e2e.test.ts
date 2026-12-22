import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 在临时仓库里真的运行 bin/orch。hc 和 herdr-app 换成假的：把收到的命令记下来，不碰真实的终端和窗口。

const ORCH = resolve(import.meta.dir, "../bin/orch");
let root: string;
let repo: string;
let hcLog: string;

function sh(cmd: string[], cwd: string) {
  const { ORCH_WORKER: _, ...env } = process.env;
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...env, PATH: `${root}/bin:${process.env.PATH}`, HC_TERMINAL_ID: "t1" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const orch = (...args: string[]) => sh([ORCH, ...args], repo);
const hcCalls = () => (existsSync(hcLog) ? readFileSync(hcLog, "utf8") : "");

function stub(name: string, body: string): void {
  writeFileSync(`${root}/bin/${name}`, `#!/bin/sh\n${body}\n`);
  chmodSync(`${root}/bin/${name}`, 0o755);
}

function writeTasks(tasks: unknown): void {
  const path = `${repo}/.orch/r/run.json`;
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), tasks }));
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "orch-e2e-")));
  repo = `${root}/repo`;
  hcLog = `${root}/hc.log`;
  mkdirSync(`${root}/bin`);
  mkdirSync(repo);
  stub("hc", `echo "$*" >> '${hcLog}'`);
  stub("herdr-app", `[ "$1" = ls ] && echo '{"spaces":[{"id":"sp1","tabs":[{"id":"tb1","name":"x","terminals":[{"terminal":"t1","pane":"p1"}]}]}]}'; exit 0`);
  sh(["git", "init", "-q"], repo);
  sh(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"], repo);
  expect(orch("init", "r", "--mode", "auto").code).toBe(0);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a misspelt --dry-run does not kill the workers", () => {
  writeTasks({ A: { title: "a", workers: [{ role: "implementer", attempt: 1, address: "t9", worktree: "/nonexistent", mode: "branch", delivered: true }] } });
  const typo = orch("clean", "r", "--dryrun");
  expect(typo.code).toBe(64);
  expect(typo.err).toContain("--dry-run");
  expect(hcCalls()).not.toContain("kill");

  expect(orch("clean", "r").code).toBe(0);
  expect(hcCalls()).toContain("kill t9");
});

test("a review that could not check an acceptance point is not reported as a pass", () => {
  const sha = sh(["git", "rev-parse", "HEAD"], repo).out.trim();
  writeTasks({ A: { title: "a", workers: [{ role: "reviewer", attempt: 1, address: "t9", worktree: repo, mode: "detached", delivered: true, sha, acceptance: ["按钮变灰", "真机上能打开"] }] } });
  const result = (second: unknown) => writeFileSync(`${repo}/.orch/r/results/A-reviewer-1.json`, JSON.stringify({
    task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", head_sha: sha, findings: [],
    coverage: [{ n: 1, status: "pass", evidence: "测试通过" }, second],
  }));

  result({ n: 2, status: "unverifiable", reason: "没有设备" });
  const open = orch("result", "r", "A", "reviewer");
  expect(open.code).toBe(0);
  expect(open.out).not.toContain("结论：通过");
  expect(open.out).toContain("第 2 条 真机上能打开：没有设备");

  result({ n: 2, status: "pass", evidence: "真机打开过" });
  const passed = orch("result", "r", "A", "reviewer").out;
  expect(passed).toContain("结论：通过");
  // 打出来的下一步要能照抄
  expect(passed).toContain("orch stage r A done");
});

test("an unchecked point is listed even when the ledger has no acceptance points", () => {
  writeFileSync(`${repo}/.orch/r/results/A-reviewer-1.json`, JSON.stringify({
    task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", findings: [], coverage: [{ n: 1, status: "unverifiable", reason: "没有设备" }],
  }));
  const r = orch("result", "r", "A", "reviewer");
  expect(r.out).toContain("结论：有验收点没验");
  expect(r.out).toContain("第 1 条：没有设备");
});

test("spawn takes every documented option, and a review can run next to its implementer", () => {
  // 假的 hc：起得来、马上就绪、收得到消息
  stub("hc", `echo "$*" >> '${hcLog}'
case "$1" in
  run) echo "{\\"address\\":\\"t9$(grep -c '^run' '${hcLog}')\\"}" ;;
  get) echo '{"state":"live","status":{"state":"idle"}}' ;;
  send) echo '{"started":true}' ;;
esac`);
  const put = (path: string, text: string) => { mkdirSync(join(repo, path, ".."), { recursive: true }); writeFileSync(join(repo, path), text); };
  put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n");
  put(".claude/skills/extra/SKILL.md", "x");
  put(".orch/r/plan.toml", 'goal = "g"\n[[tasks]]\nid = "A"\ntitle = "a"\nrole = "implementer"\ndeps = []\nfiles = ["src/"]\nverify = "true"\n');
  put(".orch/r/briefs/A-1.md", "GOAL x\nACCEPTANCE\n- 按钮变灰\n");
  expect(orch("plan", "r").code).toBe(0);

  const brief = ".orch/r/briefs/A-1.md";
  const built = orch("spawn", "r", "A", "implementer", "--brief", brief, "--title", "登录", "--base", "HEAD", "--skill", "extra", "--model", "opus", "--effort", "high", "--allow-overlap");
  expect(built.err).toBe("");
  expect(built.code).toBe(0);
  const reviewed = orch("spawn", "r", "A", "reviewer", "--brief", brief, "--sha", "HEAD", "--task-brief", brief);
  expect(reviewed.err).toBe("");
  expect(reviewed.code).toBe(0);
  expect(JSON.parse(reviewed.out).name).not.toBe(JSON.parse(built.out).name);

  // 参数认得，是因为已经送达过才拒绝
  const again = orch("deliver", "r", "A", "implementer", "--brief", brief, "--skill", "extra");
  expect(again.code).toBe(1);
  expect(again.err).toContain("已经送达过");
});
