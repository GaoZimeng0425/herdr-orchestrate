import { expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { main } from "./cli";
import { CODES, codeIn, describeError, Exit } from "./errors";

const sources = readdirSync(import.meta.dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "testkit.ts")
  .map((f) => ({ f, text: readFileSync(`${import.meta.dir}/${f}`, "utf8") }));

function errOf(argv: readonly string[], env: Record<string, string>): { code: number; err: string } {
  const err = spyOn(process.stderr, "write").mockImplementation(() => true);
  const out = spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    return { code: main(argv, env), err: err.mock.calls.flat().join("") };
  } finally {
    err.mockRestore();
    out.mockRestore();
  }
}

test("every error orch prints says which one it is, then what to do", () => {
  expect(errOf(["spawn"], {})).toEqual({ code: 64, err: expect.stringMatching(/^orch spawn: \[BAD_ARGS\] 缺少参数/) });
  expect(errOf(["ready", "no-such-run"], {})).toEqual({ code: 1, err: expect.stringMatching(/^orch ready: \[NO_RUN\] .*no-such-run/) });
  expect(errOf(["spwan"], {})).toEqual({ code: 64, err: expect.stringMatching(/^orch: \[BAD_ARGS\] .*spwan/) });
  expect(errOf(["spawn"], { ORCH_WORKER: "1" })).toEqual({ code: 5, err: expect.stringMatching(/^orch: \[IN_WORKER\] /) });
});

test("something nobody foresaw is marked as orch's own fault, not dressed up as a known one", () => {
  expect(describeError(new TypeError("x is undefined"))).toBe("[INTERNAL] x is undefined");
  expect(describeError(new Exit("NO_SLOT", "满了"))).toBe("[NO_SLOT] 满了");
});

test("the code can be read back out of what another orch printed", () => {
  expect(codeIn("orch spawn: [NO_SLOT] 本机满了，见 [defaults]")).toBe("NO_SLOT");
  expect(codeIn("orch spawn: 旧的报错 [defaults]")).toBeUndefined();
});

test("no error is thrown without a code", () => {
  const bare = sources.flatMap(({ f, text }) => [...text.matchAll(/new Error\(/g)].map(() => f));
  expect(bare).toEqual([]);
});

// 没有类型检查的地方写错了 code，退出码会变成空的：这里再拦一道
test("every code in use is on the list, and every one on the list is used", () => {
  const used = new Set(sources.filter(({ f }) => f !== "errors.ts").flatMap(({ text }) => [...text.matchAll(/"([A-Z][A-Z_]+)"/g)].map((m) => m[1]!)));
  const known = Object.keys(CODES);
  expect(known.filter((c) => !used.has(c) && c !== "INTERNAL")).toEqual([]);
  const thrown = sources.flatMap(({ text }) => [...text.matchAll(/new Exit\("([^"]+)"/g)].map((m) => m[1]!));
  expect(thrown.filter((c) => !known.includes(c))).toEqual([]);
});
