import { describe, expect, test } from "bun:test";
import { fixFingerprint, judgeReview, needsOwnTask, resultProblem } from "./verdict";

// [策略:补测] 这个文件是实现之后补的，不是先红后绿。

const finding = (severity: string, summary: string) => ({ file: "app/login.ts", line: 12, severity, summary, evidence: "npm test -- login → 1 failed" });
const review = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ task: "A", role: "reviewer", outcome: "succeeded", verdict: "unit-test-verified", findings: [], evidence: [], skipped: [], deviations: [], followups: [], questions: [], ...over });
/** 约定：这几组输入都是格式正确的，判定只能是一个结论，不能是「格式不对」。 */
const only = (r: ReturnType<typeof judgeReview>) => {
  if (typeof r === "string") throw new Error(r);
  return r;
};

describe("judgeReview", () => {
  test("minor findings alone pass; one major asks for fixes", () => {
    expect(only(judgeReview(review({ findings: [finding("minor", "命名看不懂"), finding("minor", "少了注释")] })))).toEqual({
      judgement: "pass",
      why: expect.stringContaining("没有 blocker 和 major"),
      fix: [],
      minor: [{ severity: "minor", at: "app/login.ts:12", summary: "命名看不懂" }, { severity: "minor", at: "app/login.ts:12", summary: "少了注释" }],
    });
    expect(only(judgeReview(review({ findings: [finding("minor", "命名看不懂"), finding("major", "没处理未登录")] })))).toEqual({
      judgement: "fix",
      why: "有 blocker 或 major",
      fix: [{ severity: "major", at: "app/login.ts:12", summary: "没处理未登录" }],
      minor: [{ severity: "minor", at: "app/login.ts:12", summary: "命名看不懂" }],
    });
  });

  test("a failed verification asks for fixes even when no finding is listed", () => {
    expect(only(judgeReview(review({ verdict: "verifier-failed" })))).toEqual({ judgement: "fix", why: expect.stringContaining("verifier-failed"), fix: [], minor: [] });
  });

  test("a blocked verification is not a pass", () => {
    expect(only(judgeReview(review({ verdict: "verifier-blocked" })))).toEqual({ judgement: "blocked", why: expect.stringContaining("重评"), fix: [], minor: [] });
  });

  test("a reviewer that failed or stopped to ask gives no verdict of its own", () => {
    expect(only(judgeReview(review({ outcome: "failed", findings: [finding("minor", "顺手看到的")] })))).toEqual({ judgement: "failed", why: expect.stringContaining("failure.md"), fix: [], minor: [] });
    expect(only(judgeReview(review({ outcome: "blocked", questions: ["要不要改接口？"] })))).toEqual({ judgement: "blocked", why: expect.stringContaining("1 个问题"), fix: [], minor: [] });
  });

  test("a reviewer that failed or stopped to ask need not have written a verdict or findings at all", () => {
    expect(only(judgeReview({ outcome: "failed" }))).toMatchObject({ judgement: "failed", fix: [], minor: [] });
    expect(only(judgeReview({ outcome: "blocked", questions: ["要不要改接口？"] }))).toMatchObject({ judgement: "blocked", fix: [], minor: [] });
  });

  test("a review that only type-checked is left for the coordinator to confirm", () => {
    expect(only(judgeReview(review({ verdict: "type-check-only" })))).toEqual({ judgement: "confirm", why: expect.stringContaining("type-check-only"), fix: [], minor: [] });
  });

  describe("acceptance points the reviewer could not check", () => {
    const pass = { n: 1, status: "pass", evidence: "看过" };
    const open = { n: 2, status: "unverifiable", reason: "没有真机" };

    test("one of them is enough to not be a pass", () => {
      expect(only(judgeReview(review({ coverage: [pass, open] })))).toMatchObject({ judgement: "unverified", unverified: [{ n: 2, reason: "没有真机" }] });
      expect(only(judgeReview(review({ verdict: "type-check-only", coverage: [pass, open] }))).judgement).toBe("unverified");
    });

    test("a point without a usable number still counts", () => {
      expect(only(judgeReview(review({ coverage: [pass, { ...open, n: "2" }] })))).toMatchObject({ judgement: "unverified", unverified: [{ reason: "没有真机" }] });
    });

    test("all points checked is a pass", () => {
      expect(only(judgeReview(review({ coverage: [pass] }))).judgement).toBe("pass");
    });

    test("fixes come first, and the open points are still listed", () => {
      expect(only(judgeReview(review({ findings: [finding("major", "没处理未登录")], coverage: [open] })))).toMatchObject({ judgement: "fix", unverified: [{ n: 2, reason: "没有真机" }] });
    });

    test("a blocked verification stays blocked", () => {
      expect(only(judgeReview(review({ verdict: "verifier-blocked", coverage: [open] }))).judgement).toBe("blocked");
    });
  });

  test("an unknown severity is reported instead of being sorted into a bucket", () => {
    expect(judgeReview(review({ findings: [finding("minor", "小事"), finding("critical", "合进去就崩")] }))).toBe('findings 第 2 条的 severity 是 "critical"，只能是 blocker / major / minor');
  });

  test("a missing verdict or findings is reported", () => {
    const noVerdict = review();
    delete noVerdict.verdict;
    expect(judgeReview(noVerdict)).toContain("verdict");
    expect(judgeReview(review({ findings: "没发现问题" }))).toContain("findings");
  });
});

describe("fixFingerprint", () => {
  const two = [
    { file: "app/login.ts", line: 12, severity: "major", summary: "没处理 未登录" },
    { file: "b.ts", line: 1, severity: "blocker", summary: "会崩" },
  ];
  const print = (findings: unknown[]) => fixFingerprint(only(judgeReview(review({ findings }))));

  test("the order of the findings does not matter", () => {
    expect(print(two)).toBe(print([...two].reverse()));
  });

  test("letter case and whitespace do not matter, wording does", () => {
    expect(print(two)).toBe(print([
      { file: "app/login.ts", line: 12, severity: "major", summary: "没处理\n未登录" },
      { file: "B.TS", line: 1, severity: "blocker", summary: "  会崩" },
    ]));
    expect(print(two)).not.toBe(print([{ file: "app/login.ts", line: 12, severity: "major", summary: "没处理未登录" }, two[1]]));
  });

  test("a minor finding added next to them does not make it a new round", () => {
    expect(print([...two, { file: "x.ts", line: 0, severity: "minor", summary: "小事" }])).toBe(print(two));
  });

  test("nothing to fix gives an empty fingerprint", () => {
    expect(fixFingerprint(only(judgeReview(review({ verdict: "verifier-failed" }))))).toBe("");
  });
});

describe("resultProblem", () => {
  test("accepts a result written for this task", () => {
    expect(resultProblem(review(), "A")).toBeUndefined();
  });

  test("a result written for another task is refused", () => {
    expect(resultProblem(review({ task: "B" }), "A")).toContain("不是 A");
    expect(resultProblem(review({ task: "" }), "A")).toContain("不是 A");
  });

  test("an outcome outside the three is refused", () => {
    expect(resultProblem(review({ outcome: "done" }), "A")).toContain("outcome");
    expect(resultProblem("not even an object", "A")).toBe("结果文件不是一个 JSON 对象");
  });
});

describe("needsOwnTask", () => {
  const minor = (summary: string) => needsOwnTask({ severity: "minor", at: "", summary });

  test("a serious problem an earlier task of this run brought in needs its own task", () => {
    expect(minor("前面任务带来的（本来算 major）：登录失败返回 500")).toBe(true);
    expect(minor("「前面任务带来的（本来算 blocker）：」启动就崩")).toBe(true);
    expect(minor("前面任务带来的(本来算major): 登录失败返回 500")).toBe(true);
  });

  test("without a level it cannot be ruled out", () => {
    expect(minor("前面任务带来的：登录失败返回 500")).toBe(true);
    expect(minor("前面任务带来的：minor 版本号写错，启动就崩")).toBe(true);
  });

  test("small, old and ordinary ones do not", () => {
    expect(minor("前面任务带来的（本来算 minor）：命名含糊")).toBe(false);
    expect(minor("原来就有（本来算 major）：没处理空值")).toBe(false);
    expect(minor("命名含糊，和前面任务带来的不一致")).toBe(false);
  });

  test("what already goes back to the implementer is not listed twice", () => {
    expect(needsOwnTask({ severity: "major", at: "", summary: "前面任务带来的（本来算 major）：这次改动又抄了一份" })).toBe(false);
  });
});
