import { describe, expect, test } from "bun:test";
import { changedParts, designProblems, parseDesign, settledOf } from "./design";

const FULL = `# 技术方案

## 方向
用现成的解码库。

## 没选的
自己写解析：两千行，没人维护。

## 用户定的
- 用库（2026-12-25）

## 各任务

### login 登录接口
会话存数据库。

\`\`\`sh
## 这是注释，不是标题
### 这也是
\`\`\`

### typo
不用方案：改一个错别字

### sync
待定：等接口文档
`;

describe("parseDesign", () => {
  test("reads each task's part, and headings inside a code block are not headings", () => {
    const { parts } = parseDesign(FULL);
    expect(parts.map((p) => [p.id, p.kind])).toEqual([["login", "follow"], ["typo", "small"], ["sync", "open"]]);
    expect(parts[0]!.text).toContain("### 这也是");
    expect(parts[2]!.text).toBe("待定：等接口文档");
  });

  test("an ascii colon marks a part the same way", () => {
    expect(parseDesign("## 各任务\n### a\n不用方案: 一行\n").parts[0]!.kind).toBe("small");
  });

  test("a code block ends where markdown ends it", () => {
    const ids = (block: string) => parseDesign(`## 各任务\n### a\n${block}\n### b\n用库\n`).parts.map((p) => p.id);
    expect(ids("````md\n```sh\n### 注释\n```\n### 注释\n````")).toEqual(["a", "b"]);
    expect(ids("```{ a: 1 }```")).toEqual(["a", "b"]);
    expect(ids("~~~\n```\n### 注释\n~~~")).toEqual(["a", "b"]);
  });
});

describe("designProblems", () => {
  const problems = (text: string, writers: readonly string[], all = writers) => designProblems(parseDesign(text), writers, all).join("\n");

  test("a complete design has none", () => {
    expect(problems(FULL, ["login", "typo", "sync"])).toBe("");
  });

  test("everything missing is reported at once", () => {
    const out = problems("## 方向\n\n## 各任务\n### login\n用库\n### logn\n用库\n### typo\n不用方案：\n### empty\n", ["login", "typo", "empty", "gone"]);
    for (const s of ["「方向」", "「没选的」", "「用户定的」", "logn", "typo", "empty", "gone"]) expect(out).toContain(s);
    expect(out).not.toContain("「login」");
  });

  test("a batch of small changes needs no direction", () => {
    expect(problems("## 各任务\n### a\n不用方案：一行\n", ["a"])).toBe("");
  });

  test("a mark that is not written the agreed way is a problem, not a design to follow", () => {
    for (const text of ["待定", "待定，等结论", "**待定**：等结论", "- 待定：等结论", "待定（等结论）", "状态：待定", "用库。\n待定：过期时间", "不用方案", "> 不用方案，一行"]) {
      expect([text, problems(`## 方向\nx\n## 没选的\nx\n## 用户定的\nx\n## 各任务\n### a\n${text}\n`, ["a"])]).toEqual([text, expect.stringContaining("a")]);
    }
    expect(problems("## 方向\nx\n## 没选的\nx\n## 用户定的\nx\n## 各任务\n### a\n订单有三种状态：待定、已付、已退\n", ["a"])).toBe("");
  });

  test("the same task twice is a problem: only one of them would reach the worker", () => {
    expect(problems("## 各任务\n### a\n不用方案：一行\n### a\n不用方案：两行\n", ["a"])).toContain("a");
  });
});

describe("changedParts", () => {
  const settled = (text: string) => settledOf(text, parseDesign(text));
  const changed = (before: string, after: string) => changedParts(settled(before), settled(after), parseDesign(after)).map((p) => p.id);
  const parts = (a: string, direction = "x") => `## 方向\n${direction}\n## 各任务\n### a\n${a}\n`;

  test("someone following a design hears that there is none to follow any more", () => {
    expect(changed(parts("用库"), parts("不用方案：一行"))).toEqual(["a"]);
    expect(changed(parts("不用方案：一行"), parts("用库"))).toEqual(["a"]);
  });

  test("a task that never had a design has nothing to hear", () => {
    expect(changed(parts("不用方案：一行"), parts("不用方案：两行", "y"))).toEqual([]);
  });
});
