import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffSnapshots, snapshotAt } from "./snapshot";

// [策略:补测] 这个文件是实现之后补的，不是先红后绿。

test("the same directory twice shows no difference", () => {
  const s = { head: "abc", dirty: [" M a.ts"] };
  expect(diffSnapshots(s, { head: "abc", dirty: [" M a.ts"] })).toBeUndefined();
});

test("a change that appeared while the worker ran is reported", () => {
  expect(diffSnapshots({ head: "abc", dirty: [] }, { head: "abc", dirty: ["?? debug.log"] })?.appeared).toEqual(["?? debug.log"]);
});

test("a commit made by the worker moves HEAD", () => {
  expect(diffSnapshots({ head: "abc", dirty: [] }, { head: "def", dirty: [] })?.headTo).toBe("def");
});

test("a pending change the worker did away with is reported", () => {
  expect(diffSnapshots({ head: "abc", dirty: [" M wip.ts"] }, { head: "abc", dirty: [] })?.vanished).toEqual([" M wip.ts"]);
});

describe("a real git directory", () => {
  const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  let dir = "";

  beforeEach(() => {
    // 不碰本机的 git 配置：签名、hooks、status 的设置都会改变输出
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    dir = mkdtempSync(join(tmpdir(), "orch-snapshot-"));
    git("init", "-q");
    writeFileSync(join(dir, "a.ts"), "a\n");
    git("add", "a.ts");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"] as const) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  function git(...args: string[]): string {
    const p = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return p.stdout.toString().trim();
  }

  test("records HEAD and pending changes, and tells a changed directory from an untouched one", () => {
    const place = { repo: dir, home: "" };
    const before = snapshotAt(place, dir);
    expect(before).toEqual({ head: git("rev-parse", "HEAD"), dirty: [] });
    expect(diffSnapshots(before, snapshotAt(place, dir))).toBeUndefined();

    writeFileSync(join(dir, "a.ts"), "changed\n");
    writeFileSync(join(dir, "debug.log"), "x");
    expect(diffSnapshots(before, snapshotAt(place, dir))?.appeared).toEqual([" M a.ts", "?? debug.log"]);
  });
});
