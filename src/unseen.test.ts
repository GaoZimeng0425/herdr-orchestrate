import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unseenBy } from "./unseen";

let repo: string;
const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
const put = (path: string, text = "x") => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "orch-unseen-")));
  git("init", "-q");
  for (const p of ["src/a.ts", "docs/old.md", ".gitignore"]) put(p, p === ".gitignore" ? "secret/\n" : "x");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("nothing is missing when everything mentioned is committed", () => {
  put("notes.txt");
  expect(unseenBy(repo, ["照 docs/old.md 做，改 src/a.ts"])).toEqual([]);
});

test("a file in a folder nobody committed is found by the path the brief uses", () => {
  put("计划/怎么做.md");
  put("docs/specs/login/spec.md");
  expect(unseenBy(repo, ["照`计划/怎么做.md`的「标签」一节"])).toEqual(["计划/"]);
  expect(unseenBy(repo, ["以 ./docs/specs/login/spec.md 为准"])).toEqual(["docs/specs/"]);
  expect(unseenBy(repo, ["以 docs/specs 里的为准"])).toEqual(["docs/specs/"]);
});

test("a committed file with later edits counts: the worker would read the old one", () => {
  put("docs/old.md", "改过");
  expect(unseenBy(repo, ["", "照 docs/old.md 做"])).toEqual(["docs/old.md"]);
});

test("a staged file is still not committed", () => {
  put("docs/new.md");
  git("add", "docs/new.md");
  expect(unseenBy(repo, ["照 docs/new.md 做"])).toEqual(["docs/new.md"]);
});

test("only the file itself counts: not a longer name, not an absolute path, not an ignored one", () => {
  for (const p of ["docs/new.md", "plan/x.md", "secret/key"]) put(p);
  expect(unseenBy(repo, ["docs/new.md.bak、old-docs/new.md、plan 这个词、secret/key"])).toEqual([]);
  // 写绝对路径的，worker 直接读这个目录里的，看得到
  expect(unseenBy(repo, [`见 ${repo}/docs/new.md`])).toEqual([]);
});
