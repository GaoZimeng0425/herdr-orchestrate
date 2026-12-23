import { describe, expect, test } from "bun:test";
import { reviewProblems } from "./review";

const SHA = "018a3f372f938678eb62c267f65d5eec2094f26c";
const want = { acceptance: ["非空时文案提到企业名。", "结果文件含 cause。"], sha: SHA, fullSha: () => SHA };

/** 一份合格的结果：两条验收点都交代了，一条 minor 带证据。 */
const good = () => ({
  task: "T1", role: "reviewer", outcome: "succeeded", branch: "orch/r/T1", head_sha: SHA, verdict: "unit-test-verified",
  findings: [{ file: "src/a.ts", line: 12, severity: "minor", summary: "命名含糊", evidence: "src/a.ts:12" }],
  coverage: [
    { n: 1, status: "pass", evidence: "src/a.ts:20 断言文案含企业名" },
    { n: 2, status: "pass", evidence: "results/T1-implementer-1.json 有 cause" },
  ],
  evidence: [], skipped: [], deviations: [], followups: [], questions: [],
});

describe("reviewProblems", () => {
  test("a complete result has no problems", () => {
    expect(reviewProblems(good(), want)).toEqual([]);
  });

  test("a short head sha is resolved before it is compared", () => {
    const short = "018a3f372f";
    expect(reviewProblems({ ...good(), head_sha: short }, { ...want, fullSha: (s) => (s === short ? SHA : undefined) })).toEqual([]);
  });

  test("a result about another commit is rejected", () => {
    const other = "d1421ba960d1421ba960d1421ba960d1421ba96";
    expect(reviewProblems({ ...good(), head_sha: other }, { ...want, fullSha: (s) => s }))
      .toEqual([`head_sha 对不上：结果评的是 ${other.slice(0, 12)}，这次要评的是 ${SHA.slice(0, 12)}。在要评的提交上重新起评审`]);
  });

  test("a head sha the repository does not know is rejected", () => {
    expect(reviewProblems({ ...good(), head_sha: "deadbeef" }, { ...want, fullSha: () => undefined }))
      .toEqual(['head_sha "deadbeef" 不是评审 worker 那台仓库里的提交']);
  });

  test("verdict has to be one of the five", () => {
    expect(reviewProblems({ ...good(), verdict: "approved" }, want))
      .toEqual(['verdict 不是五档之一（live-verified / unit-test-verified / type-check-only / verifier-blocked / verifier-failed）：现在是 "approved"']);
  });

  describe("findings", () => {
    test("no findings is an empty array, not a missing field", () => {
      expect(reviewProblems({ ...good(), findings: [] }, want)).toEqual([]);
      expect(reviewProblems({ ...good(), findings: undefined }, want)).toEqual(["findings 不是数组（没有发现就交空数组）"]);
    });

    test("a line number written as text is good enough", () => {
      const f = { file: "a.ts", line: "12", severity: "minor", summary: "s", evidence: "e" };
      expect(reviewProblems({ ...good(), findings: [f] }, want)).toEqual([]);
    });

    test("every finding needs a file, a line, a severity, a summary and evidence", () => {
      const bare = { file: "", line: -1, severity: "info", summary: "" };
      expect(reviewProblems({ ...good(), findings: [bare] }, want)).toEqual([
        "findings 第 1 条 缺 file",
        "findings 第 1 条 的 line 要是行号（整数；没有具体行写 0）",
        'findings 第 1 条 的 severity 只能是 blocker / major / minor，现在是 "info"',
        "findings 第 1 条 缺 summary",
        "findings 第 1 条 缺 evidence（能复现它的命令输出或路径；拿不出证据的不报）",
      ]);
    });

    test("line 0 is allowed for a finding about a whole file or a command", () => {
      const f = { file: "crates/octok-tui/src/main.rs", line: 0, severity: "major", summary: "just fn-size 退 1", evidence: "just fn-size origin/feat/tui-batch 退 1：fn run 104 行（上限 100）" };
      expect(reviewProblems({ ...good(), findings: [f] }, want)).toEqual([]);
    });
  });

  describe("coverage", () => {
    test("missing coverage says how many acceptance items were expected", () => {
      const { coverage: _drop, ...rest } = good();
      expect(reviewProblems(rest, want)).toEqual(["缺 coverage：任务 brief 有 2 条验收点，结果文件要按编号逐条交代"]);
    });

    test("an item left out is named", () => {
      expect(reviewProblems({ ...good(), coverage: [good().coverage[0]] }, want)).toEqual(["coverage 缺第 2 条（任务 brief 共 2 条验收点，一条不能漏）"]);
    });

    test("an item beyond the brief's list is rejected", () => {
      expect(reviewProblems({ ...good(), coverage: [...good().coverage, { n: 3, status: "pass", evidence: "x" }] }, want))
        .toEqual(["coverage 第 3 个的 n 是 3，任务 brief 只有 2 条验收点"]);
    });

    test("an item answered twice is rejected", () => {
      expect(reviewProblems({ ...good(), coverage: [...good().coverage, { n: 1, status: "pass", evidence: "x" }] }, want))
        .toEqual(["coverage 里第 1 条验收点交代了两次"]);
    });

    test("pass and fail say how it was confirmed", () => {
      expect(reviewProblems({ ...good(), coverage: [{ n: 1, status: "pass" }, good().coverage[1]] }, want))
        .toEqual(["coverage 第 1 条判 pass，要带 evidence（怎么确认的）"]);
    });

    test("unverifiable carries a reason and never sits next to live-verified", () => {
      const unverifiable = { n: 1, status: "unverifiable" };
      expect(reviewProblems({ ...good(), coverage: [unverifiable, good().coverage[1]] }, want)).toEqual(["coverage 第 1 条验不了，要带 reason 写明为什么"]);
      const withReason = { ...unverifiable, reason: "本轮没有真机" };
      expect(reviewProblems({ ...good(), verdict: "live-verified", coverage: [withReason, good().coverage[1]] }, want))
        .toEqual(["coverage 第 1 条验不了，verdict 却是 live-verified：真机上验过就不该有验不了的"]);
      expect(reviewProblems({ ...good(), verdict: "unit-test-verified", coverage: [withReason, good().coverage[1]] }, want)).toEqual([]);
    });

    test("a failed acceptance item needs a blocker or a major finding", () => {
      const failed = { n: 2, status: "fail", evidence: "results/T1-implementer-1.json 没有 cause" };
      const onlyMinor = { ...good(), coverage: [good().coverage[0], failed] };
      expect(reviewProblems(onlyMinor, want))
        .toEqual(["coverage 第 2 条判 fail，findings 里却没有 blocker 或 major：验收点不过就是 major，补上，或者改掉这几条的结论"]);
      const major = { file: "src/a.ts", line: 30, severity: "major", summary: "结果文件没有 cause", evidence: "cat results/T1-implementer-1.json" };
      expect(reviewProblems({ ...onlyMinor, findings: [major] }, want)).toEqual([]);
    });
  });

  test("a result that is blocked or failed is passed through, it carries no verdict to check", () => {
    const blocked = { ...good(), outcome: "blocked", verdict: undefined, findings: undefined, coverage: undefined, questions: ["要不要动契约？"] };
    expect(reviewProblems(blocked, want)).toEqual([]);
  });

  test("every missing piece is named in one go, in a fixed order", () => {
    expect(reviewProblems({ outcome: "succeeded" }, want)).toEqual([
      "verdict 不是五档之一（live-verified / unit-test-verified / type-check-only / verifier-blocked / verifier-failed）：现在是 undefined",
      "findings 不是数组（没有发现就交空数组）",
      "缺 head_sha（评审的是哪个提交）",
      "缺 coverage：任务 brief 有 2 条验收点，结果文件要按编号逐条交代",
    ]);
  });

  test("something that is not an object is one problem, not a crash", () => {
    expect(reviewProblems([], want)).toEqual(["结果文件不是一个 JSON 对象"]);
    expect(reviewProblems(null, want)).toEqual(["结果文件不是一个 JSON 对象"]);
  });
});
