import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceFile, withLock } from "./lock";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orch-lock-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("the lock is released even when the work throws", () => {
  expect(() => withLock(dir, () => { throw new Error("坏了"); })).toThrow("坏了");
  expect(withLock(dir, () => "跑了")).toBe("跑了");
});

/** 另起一个进程：拿着锁给计数加一，中间故意停一下 */
const worker = (body: string) => Bun.spawn(["bun", "-e", `
  import { readFileSync, writeFileSync } from "node:fs";
  import { withLock } from ${JSON.stringify(`${import.meta.dir}/lock`)};
  const dir = ${JSON.stringify(dir)};
  withLock(dir, () => { ${body} });
`], { stdout: "ignore", stderr: "inherit" }).exited;

test("processes take turns, also right after one died holding the lock", async () => {
  writeFileSync(`${dir}/n`, "0");
  expect(await worker("process.kill(process.pid, 'SIGKILL')")).not.toBe(0);
  const codes = await Promise.all(Array.from({ length: 8 }, () => worker("const n = Number(readFileSync(dir + '/n', 'utf8')); Bun.sleepSync(15); writeFileSync(dir + '/n', String(n + 1));")));
  expect(codes).toEqual(Array(8).fill(0));
  expect(readFileSync(`${dir}/n`, "utf8")).toBe("8");
}, 60_000);

test("replacing a file leaves nothing else behind", () => {
  replaceFile(`${dir}/a`, "1");
  replaceFile(`${dir}/a`, "2");
  expect(readFileSync(`${dir}/a`, "utf8")).toBe("2");
  expect(readdirSync(dir)).toEqual(["a"]);
});
