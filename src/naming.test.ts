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
  const name = (run: string, task: string, role: string, repo = "/code/app") => terminalName({ repo, run, task, role });

  test("shows run, task and role, lowercased, plus a short suffix", () => {
    expect(name("Login", "A", "reviewer")).toMatch(/^orch-login-a-reviewer-[a-z0-9]{4}$/);
    expect(name("登录 v2", "A.1", "implementer")).toMatch(/^orch-v2-a-1-implementer-[a-z0-9]{4}$/);
  });

  test("the same worker always gets the same name", () => {
    expect(name("login", "A", "reviewer")).toBe(name("login", "A", "reviewer"));
  });

  test("drops the run first when it does not fit, keeping the task and the round", () => {
    expect(name("a-long-run-name-1", "TASK-1234", "reviewer2")).toMatch(/^orch-task-1234-reviewer2-[a-z0-9]{4}$/);
  });

  // hc 不许两个活着的终端重名，撞了 worker 就起不来
  test("no two workers share a name, and every name is one hc accepts", () => {
    const long = "t".repeat(47);
    const names = [
      name("a-long-run-name-1", "TASK-12345", "implementer"),
      name("a-long-run-name-1", "TASK-12345", "implementer2"),
      name("a-long-run-name-1", "TASK-12345", "reviewer"),
      name("a-long-run-name-1", "TASK-12345", "reviewer2"),
      name("a-long-run-name-1", "TASK-12346", "reviewer"),
      name("a-long-run-name-2", "TASK-12345", "reviewer"),
      name("r", `${long}a`, "a-very-long-custom-role-name-here1"),
      name("r", `${long}a`, "a-very-long-custom-role-name-here2"),
      name("r", `${long}b`, "a-very-long-custom-role-name-here1"),
      // 去掉不支持的字符以后看起来一样的
      name("登录", "A", "implementer"),
      name("支付", "A", "implementer"),
      name("r", "A.1", "implementer"),
      name("r", "A-1", "implementer"),
      name("a-b", "c", "implementer"),
      name("a", "b-c", "implementer"),
      // 两个仓库用了同样的 run 和任务
      name("r", "A", "implementer", "/code/one"),
      name("r", "A", "implementer", "/code/two"),
    ];
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z0-9_-]{1,32}$/);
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
