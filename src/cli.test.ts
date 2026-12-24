import { expect, spyOn, test } from "bun:test";
import { main } from "./cli";

// [策略:补测] 这个文件是实现之后补的，不是先红后绿。

test("inside a worker orch refuses to hand out work before it does anything", () => {
  const err = spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    // spawn 缺参数本来会以 64 退出：拦在最前面，连参数都不解析
    expect(main(["spawn"], { ORCH_WORKER: "1" })).toBe(5);
    expect(err.mock.calls.flat().join("")).toContain("worker");
  } finally {
    err.mockRestore();
  }
});

test("the coordinator's own terminal runs as usual", () => {
  const err = spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    expect(main(["spawn"], { HC_TERMINAL_ID: "t1" })).toBe(64);
  } finally {
    err.mockRestore();
  }
});
