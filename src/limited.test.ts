import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { endFile, endOf, failureOf, TIMED_OUT, treeOf } from "./limited";

const limited = (seconds: string, cmd: string) => Bun.spawnSync([process.execPath, `${import.meta.dir}/limited.ts`, seconds, cmd]);

test("the whole tree is found, nobody else", () => {
  expect(treeOf(10, "  1  0\n 10  1\n 11 10\n 12 11\n 20  1\n").toSorted()).toEqual([10, 11, 12]);
});

test("what went wrong is read from how it ended", () => {
  expect(failureOf(0)).toBeUndefined();
  expect(failureOf(3)).toEqual({ code: "VERIFY_FAILED", message: "没过，退出码 3" });
  expect(failureOf(126)?.code).toBe("VERIFY_CANNOT_RUN");
  expect(failureOf(127)?.code).toBe("VERIFY_CANNOT_RUN");
  expect(failureOf(137)).toEqual({ code: "VERIFY_FAILED", message: "没过，退出码 137：被 SIGKILL 停掉了" });
  expect(failureOf(255)).toEqual({ code: "VERIFY_FAILED", message: "没过，退出码 255" });
});

test("one that is killed is not taken for one that failed on its own", () => {
  expect(limited("20", "kill -9 $$").exitCode).toBe(137);
});

test("an end that cannot be understood is not taken for a pass", () => {
  const dir = mkdtempSync(`${tmpdir()}/orch-end-`);
  const read = (text: string) => { writeFileSync(endFile(`${dir}/a.log`), text); return endOf(`${dir}/a.log`); };
  expect(read('{"end":"failed","after":{"head":"1","dirty":[]}}')).toBeUndefined();
  expect(read('{"error":null,"after":{"head":"1","dirty":[]}}')?.error).toBeNull();
  rmSync(dir, { recursive: true });
});

test("a command that finishes keeps its own exit code and output", () => {
  const r = limited("20", "echo hi; exit 7");
  expect(r.exitCode).toBe(7);
  expect(r.stdout.toString()).toBe("hi\n");
});

test("one that does not finish is stopped", () => {
  const start = Date.now();
  expect(limited("1", "sleep 60").exitCode).toBe(TIMED_OUT);
  expect(Date.now() - start).toBeLessThan(30_000);
}, 40_000);

test("one that does not finish is stopped where ps cannot be used too", () => {
  const bin = mkdtempSync(`${tmpdir()}/orch-no-ps-`);
  ["/bin/sh", "/bin/sleep", "/usr/bin/env"].forEach((x) => symlinkSync(x, `${bin}/${x.split("/").at(-1)}`));
  const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/limited.ts`, "1", "exec sleep 60"], { env: { PATH: bin } });
  rmSync(bin, { recursive: true });
  expect(r.exitCode).toBe(TIMED_OUT);
}, 40_000);
