import { expect, test } from "bun:test";
import { TIMED_OUT, treeOf } from "./limited";

const limited = (seconds: string, cmd: string) => Bun.spawnSync([process.execPath, `${import.meta.dir}/limited.ts`, seconds, cmd]);

test("the whole tree is found, nobody else", () => {
  expect(treeOf(10, "  1  0\n 10  1\n 11 10\n 12 11\n 20  1\n").toSorted()).toEqual([10, 11, 12]);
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
