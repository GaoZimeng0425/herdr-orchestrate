import { describe, expect, test } from "bun:test";
import { detectLoop } from "./loop";

// [策略:补测] 这个文件是实现之后补的，不是先红后绿。

const round = (tree: string, fingerprint: string) => ({ tree, fingerprint });

describe("detectLoop", () => {
  test("fresh work each round is not a loop", () => {
    expect(detectLoop([round("t1", "a.ts|崩")], round("t2", "b.ts|慢"))).toBeUndefined();
    expect(detectLoop([], round("t1", "a.ts|崩"))).toBeUndefined();
  });

  test("the code back at an earlier round's exact state is a loop", () => {
    // 修了一圈又绕回去
    expect(detectLoop([round("t1", "a.ts|崩"), round("t2", "a.ts|崩")], round("t1", "a.ts|崩"))).toEqual({ kind: "oscillation", round: 1 });
    // 说着改了、又评了同一个提交
    expect(detectLoop([round("t1", "a.ts|崩")], round("t1", "b.ts|新问题"))).toEqual({ kind: "oscillation", round: 1 });
  });

  test("the same things to fix two rounds running is a loop; a round in between with other findings breaks it", () => {
    expect(detectLoop([round("t1", "x"), round("t2", "一样")], round("t3", "一样"))).toEqual({ kind: "stagnation", round: 2 });
    expect(detectLoop([round("t1", "x"), round("t2", "一样")], round("t3", "换了"))).toBeUndefined();
    // 第 2 轮换了问题，第 3 轮又回到第 1 轮的：中间动过，只和上一轮比
    expect(detectLoop([round("t1", "a"), round("t2", "b")], round("t3", "a"))).toBeUndefined();
  });

  test("an empty tree or an empty list of fixes is never compared with another empty one", () => {
    // 旧账本没记 tree、那一轮的结果读不到：留下的都是空串，空串对空串不算打转
    expect(detectLoop([round("", "a")], round("", "a"))).toEqual({ kind: "stagnation", round: 1 });
    expect(detectLoop([round("t1", "")], round("t1", ""))).toEqual({ kind: "oscillation", round: 1 });
    expect(detectLoop([round("t1", ""), round("", "")], round("t2", ""))).toBeUndefined();
  });
});
