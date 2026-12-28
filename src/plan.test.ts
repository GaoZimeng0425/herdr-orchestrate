import { describe, expect, test } from "bun:test";
import { overlaps, overlapsIn, parsePlan, parseUnits, pathKey, readinessOf, UNITS_HEADER, unitsLine, type Unit } from "./plan";

// [策略:补测] 这个文件是实现之后补的，不是先红后绿。

const ROLES = { implementer: { read_only: false }, fixer: { read_only: false }, explorer: { read_only: true }, reviewer: { read_only: true } };
const task = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `${id} 的标题`, role: "implementer", deps: [], files: [`${id}/`], verify: `test ${id}`, ...over });
const q = (v: unknown) => (Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v));
const tasksToml = (tasks: readonly unknown[]) => tasks.map((t) => `[[tasks]]\n${Object.entries(t as Record<string, unknown>).map(([k, v]) => `${k} = ${q(v)}`).join("\n")}`).join("\n");
const plan = (tasks: unknown[], head = "goal = \"全部 verified\"\n") => parsePlan(`${head}\n${tasksToml(tasks)}\n`, ROLES);
const problemsOf = (r: ReturnType<typeof parsePlan>) => {
  if ("plan" in r) throw new Error("这份计划本该有问题，却通过了");
  return r.problems.join("\n");
};
const planOf = (r: ReturnType<typeof parsePlan>) => {
  if ("problems" in r) throw new Error(r.problems.join("\n"));
  return r.plan;
};
const unit = (id: string, state: string, over: Partial<Unit> = {}): Unit => ({ id, title: id, role: "implementer", deps: [], state, ...over });

describe("parsePlan", () => {
  test("a well-formed plan comes back whole", () => {
    const p = planOf(plan([task("a", { deps: ["b"] }), task("b")], 'goal = "2 个任务 verified"\n\n[[acceptance]]\nid = "A1"\ntext = "点收藏弹登录框"\ntasks = ["a"]\n'));
    expect(p.goal).toBe("2 个任务 verified");
    expect(p.tasks.map((t) => t.id)).toEqual(["a", "b"]);
    expect(p.tasks[0]!.deps).toEqual(["b"]);
    expect(p.acceptance).toEqual([{ id: "A1", text: "点收藏弹登录框", tasks: ["a"] }]);
    expect([...p.writers]).toEqual(["a", "b"]);
  });

  test("depending on a task that is not in the plan is refused", () => {
    expect(problemsOf(plan([task("a", { deps: ["ghost"] })]))).toContain("任务 a 依赖 ghost，计划里没有这个任务");
  });

  test("depending on itself is refused, once", () => {
    const text = problemsOf(plan([task("a", { deps: ["a"] })]));
    expect(text).toBe("任务 a 依赖它自己");
  });

  test("a repeated id is refused", () => {
    expect(problemsOf(plan([task("a"), task("a")]))).toContain("tasks[1]（a）：id 和前面的任务重复");
  });

  test("a dependency cycle is named", () => {
    expect(problemsOf(plan([task("a", { deps: ["b"] }), task("b", { deps: ["c"] }), task("c", { deps: ["a"] })]))).toContain("依赖成环：a → b → c → a");
  });

  test("an overall criterion that no task claims is refused", () => {
    const head = (owners: string) => `goal = "x"\n\n[[acceptance]]\nid = "A1"\ntext = "点收藏弹登录框"\ntasks = [${owners}]\n`;
    expect(problemsOf(plan([task("a")], head("")))).toContain("acceptance[0]（A1）：tasks 是空的。写这条标准落在哪个任务上，不写就没有人会查它");
  });

  test("an overall criterion claimed by a task that is not in the plan is refused", () => {
    expect(problemsOf(plan([task("a")], 'goal = "x"\n\n[[acceptance]]\nid = "A1"\ntext = "点收藏弹登录框"\ntasks = ["ghost"]\n'))).toContain("acceptance[0]（A1）：认领的任务 ghost 不在计划里");
  });

  test("a claimed criterion comes back whole; an unknown key in it is refused", () => {
    const head = (tail: string) => `goal = "x"\n\n[[acceptance]]\nid = "A1"\ntext = "点收藏弹登录框"\ntasks = ["a"]\n${tail}`;
    expect(planOf(plan([task("a")], head(""))).acceptance).toEqual([{ id: "A1", text: "点收藏弹登录框", tasks: ["a"] }]);
    expect(problemsOf(plan([task("a")], head("nonsense = 1\n")))).toContain("acceptance[0]（A1）：多出了不认识的键 nonsense");
  });

  test("a task that edits files needs a files list", () => {
    expect(problemsOf(plan([task("a", { files: [] })]))).toContain("tasks[0]（a）：files 是空的");
  });

  test("acceptance points live in the task brief, not in the plan", () => {
    const text = problemsOf(plan([task("a", { acceptance: ["a 能用"] })]));
    expect(text).toContain("tasks[0]（a）：多出了不认识的键 acceptance");
    expect(text).toContain("写在这个任务的 brief 的 ACCEPTANCE 栏");
    expect(planOf(plan([task("a")])).tasks[0]).not.toHaveProperty("acceptance");
  });

  test("a task that edits files needs a verify command", () => {
    expect(problemsOf(plan([task("a", { verify: "" })]))).toContain("tasks[0]（a）：没有 verify");
  });

  test("a read-only task needs none of them", () => {
    expect(planOf(plan([task("look", { role: "explorer", files: [], verify: "" })])).writers.size).toBe(0);
  });

  test("a missing goal is refused", () => {
    expect(problemsOf(plan([task("a")], "\n"))).toContain("goal：");
  });

  test("a command for the whole is optional, and has to be a command", () => {
    expect(planOf(plan([task("a")])).verify).toBe("");
    expect(planOf(plan([task("a")], 'goal = "x"\nverify = "make test"\n')).verify).toBe("make test");
    expect(problemsOf(plan([task("a")], 'goal = "x"\nverify = ""\n'))).toContain("verify：");
  });

  test("a bad id is refused, saying what an id may contain", () => {
    expect(problemsOf(plan([task("a b")]))).toContain('tasks[0]（a b）：id 是 "a b"');
  });

  test("an unknown role is refused, listing the roles there are", () => {
    expect(problemsOf(plan([task("a", { role: "tester" })]))).toContain('role "tester" 不在 roles.toml 里（有：implementer, fixer, explorer, reviewer）');
  });

  test("an unknown key in a task is refused", () => {
    expect(problemsOf(plan([task("a", { foo: 1 })]))).toContain("tasks[0]（a）：多出了不认识的键 foo");
  });

  test("an unknown key at the top is refused", () => {
    expect(problemsOf(plan([task("a")], 'goal = "x"\nnonsense = 1\n'))).toContain("多出了不认识的键：nonsense");
  });

  test("every problem comes back at once", () => {
    const text = problemsOf(plan([task("a b", { role: "tester", foo: 1 })], "\n"));
    for (const part of ["goal：", 'id 是 "a b"', 'role "tester"', "多出了不认识的键 foo"]) expect(text).toContain(part);
  });

  test("a path that is absolute, climbs up, or uses backslashes is refused", () => {
    const text = problemsOf(plan([task("a", { files: ["/etc", "../x", "a\\b"] })]));
    expect(text).toContain("/etc 以 / 开头");
    expect(text).toContain("../x 里有 ..");
    expect(text).toContain("a\\b 用了反斜杠");
  });

  test("text that is not TOML is refused without throwing", () => {
    expect(problemsOf(parsePlan("[[tasks", ROLES))).toMatch(/^不是合法的 TOML/);
    expect(problemsOf(plan([]))).toContain("[[tasks]]：一个任务都没有");
  });
});

describe("pathKey and overlaps", () => {
  test("case, a leading ./ and a trailing slash do not distinguish two paths", () => {
    expect(pathKey("./A/b/")).toBe(pathKey("a/b"));
    expect(overlaps(pathKey("./A/b/"), pathKey("a/b"))).toBe(true);
  });

  test("a folder covers what is under it; a name that merely starts the same does not", () => {
    expect(overlaps("app", "app/src/login.ts")).toBe(true);
    expect(overlaps("app/src/login.ts", "app")).toBe(true);
    expect(overlaps("app/api", "app/apis")).toBe(false);
  });

  test("a glob stands for the folder before its first wildcard", () => {
    expect(pathKey("app/src/**/login.ts")).toBe("app/src");
    expect(overlaps(pathKey("app/src/**/login.ts"), pathKey("app/src/ui/x.tsx"))).toBe(true);
    expect(overlaps(pathKey("app/src/**/*.ts"), pathKey("app/test/x.ts"))).toBe(false);
  });
});

describe("overlapsIn", () => {
  const two = (extra: Record<string, unknown>) => planOf(plan([task("a", { files: ["app/login/"] }), task("b", { files: ["app/login/x.ts"], ...extra })]));

  test("two independent tasks editing the same files are reported together with the files", () => {
    expect(overlapsIn(two({}))).toEqual([{ a: "a", b: "b", paths: ["app/login/"] }]);
  });

  test("tasks joined by a dependency, or read-only tasks, are not", () => {
    expect(overlapsIn(two({ deps: ["a"] }))).toEqual([]);
    const readers = planOf(plan([task("a", { files: ["app/"] }), task("look", { role: "reviewer", files: ["app/"], verify: "" })]));
    expect(overlapsIn(readers)).toEqual([]);
    expect(overlapsIn(two({ files: ["web/other.ts"] }))).toEqual([]);
  });
});

describe("units.tsv", () => {
  test("a line is written for each task and reads back the same; tabs in a title cannot break the row", () => {
    const text = `${UNITS_HEADER}\n${unitsLine(task("a", { title: "登录\t弹框" }))}\n${unitsLine(task("b", { deps: ["a"] }))}\n`;
    expect(parseUnits(text)).toEqual([
      { id: "a", title: "登录 弹框", role: "implementer", deps: [], state: "ready" },
      { id: "b", title: "b 的标题", role: "implementer", deps: ["a"], state: "pending" },
    ]);
  });

  test("several dependencies are separated by commas, blank lines are skipped", () => {
    expect(parseUnits(`${UNITS_HEADER}\na\tt\timplementer\tb, c,,\tlanded\t\n\n`)).toEqual([{ id: "a", title: "t", role: "implementer", deps: ["b", "c"], state: "landed" }]);
  });
});

describe("readinessOf", () => {
  const p = planOf(plan([task("a", { files: ["shared/"] }), task("b", { deps: ["a"], files: ["shared/"] }), task("c", { files: ["shared/x.ts"] }), task("look", { role: "explorer", deps: ["a"], files: [], verify: "" })]));

  test("a task outside the plan is not checked", () => {
    expect(readinessOf(p, [], "ad-hoc", false)).toBeUndefined();
  });

  test("a task waits for its dependencies, and says what each is now", () => {
    expect(readinessOf(p, [unit("a", "running")], "b", false)).toEqual({ state: "waits", code: "DEPS_NOT_READY", why: "等 a（现在 running）到 verified" });
    expect(readinessOf(p, [], "b", false)).toEqual({ state: "waits", code: "DEPS_NOT_READY", why: "等 a（不在 units.tsv 里，重跑 orch plan）到 verified" });
    expect(readinessOf(p, [unit("a", "verified")], "b", false)).toEqual({ state: "ready" });
    expect(readinessOf(p, [unit("a", "landed")], "b", false)).toEqual({ state: "ready" });
  });

  test("a task that would edit files a busy task is editing waits for it", () => {
    expect(readinessOf(p, [unit("c", "fixing")], "a", false)).toEqual({ state: "waits", code: "FILES_BUSY", why: "等 c 到 verified：都改 shared/" });
  });

  test("it does not wait for itself, for a finished task, or when told to allow the overlap", () => {
    expect(readinessOf(p, [unit("a", "fixing")], "a", false)).toEqual({ state: "ready" });
    expect(readinessOf(p, [unit("c", "verified")], "a", false)).toEqual({ state: "ready" });
    expect(readinessOf(p, [unit("c", "review")], "a", true)).toEqual({ state: "ready" });
  });

  test("a read-only task waits for dependencies only", () => {
    expect(readinessOf(p, [unit("a", "running"), unit("look", "ready", { deps: ["a"] })], "look", false)).toEqual({ state: "waits", code: "DEPS_NOT_READY", why: "等 a（现在 running）到 verified" });
    // c 在跑、也在改 shared/，但 look 只读，不跟它抢
    expect(readinessOf(p, [unit("a", "verified"), unit("c", "running")], "look", false)).toEqual({ state: "ready" });
  });
});
