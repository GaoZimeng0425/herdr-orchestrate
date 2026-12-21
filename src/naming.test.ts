import { describe, expect, test } from "bun:test";
import { fill, terminalName, tabTitle, paneTitle, coordinatorTitle } from "./naming";

describe("fill", () => {
  test("replaces every placeholder", () => {
    expect(fill("../{repo}-{task}", { repo: "app", task: "A" })).toBe("../app-A");
  });

  test("an unknown placeholder is an error", () => {
    expect(() => fill("{nope}", {})).toThrow("{nope}");
  });
});

describe("terminalName", () => {
  test("lowercases and keeps hc's allowed characters", () => {
    expect(terminalName("Login", "A", "reviewer")).toBe("orch-login-a-reviewer");
  });

  test("replaces other characters with dashes", () => {
    expect(terminalName("登录 v2", "A.1", "implementer")).toBe("orch-v2-a-1-implementer");
  });

  test("never exceeds 32 characters", () => {
    expect(terminalName("a-very-long-run-name-indeed", "task-with-long-id", "implementer").length).toBeLessThanOrEqual(32);
  });
});

describe("tabTitle", () => {
  test("shows task and stage", () => {
    expect(tabTitle("A", "登录接口", "评审")).toBe("A 登录接口 · 评审");
  });

  test("done and failed stages attach as marks", () => {
    expect(tabTitle("A", "登录接口", "done")).toBe("A 登录接口 ✓");
    expect(tabTitle("A", "登录接口", "failed")).toBe("A 登录接口 ✗");
  });
});

describe("coordinatorTitle", () => {
  test("shows the run and its current level", () => {
    expect(coordinatorTitle("login", "auto")).toBe("编排 · login · auto");
  });
});

describe("paneTitle", () => {
  test("maps known roles to Chinese labels", () => {
    expect(paneTitle("implementer", 1)).toBe("实现");
    expect(paneTitle("reviewer", 1)).toBe("评审");
  });

  test("retries carry their attempt number", () => {
    expect(paneTitle("implementer", 2)).toBe("实现 #2");
  });

  test("an unknown role shows its own name", () => {
    expect(paneTitle("docs", 1)).toBe("docs");
  });
});
