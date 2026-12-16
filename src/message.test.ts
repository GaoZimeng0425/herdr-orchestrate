import { expect, test } from "bun:test";
import { buildMessage } from "./message";

test("message carries rules, skill paths, brief, report target and standing orders in order", () => {
  const m = buildMessage({
    task: "A",
    rules: "你是评审 worker。",
    skills: ["/h/.claude/skills/blast-radius/SKILL.md"],
    brief: "GOAL 评审 A",
    reportPath: "/repo/.orch/r/results/A-reviewer.json",
    coordinator: "t1t3",
    standing: "1. 不许 push",
  });
  const order = ["你是评审 worker。", "/h/.claude/skills/blast-radius/SKILL.md", "GOAL 评审 A", "/repo/.orch/r/results/A-reviewer.json", "t1t3", "1. 不许 push"]
    .map((s) => m.indexOf(s));
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test("no skills says so instead of an empty list", () => {
  const m = buildMessage({ task: "A", rules: "r", skills: [], brief: "b", reportPath: "p", coordinator: "t", standing: "s" });
  expect(m).toContain("（无）");
});

test("a remote worker is told to write results back to the coordinator's machine", () => {
  const m = buildMessage({ task: "A", rules: "r", skills: [], brief: "b", reportPath: "/repo/.orch/r/results/A-implementer.json", coordinator: "home-mac/t1", standing: "s", reportVia: "home-mac" });
  expect(m).toContain("hc file write --on home-mac");
  expect(m).toContain("hc file read --on home-mac");
  expect(m).toContain("home-mac/t1");
});

test("a local worker gets no remote write instructions", () => {
  const m = buildMessage({ task: "A", rules: "r", skills: [], brief: "b", reportPath: "p", coordinator: "t1", standing: "s" });
  expect(m).not.toContain("hc file write");
});

test("the worker is told its task id, so its report names the task and not the run", () => {
  const m = buildMessage({ task: "S", rules: "r", skills: [], brief: "b", reportPath: "p", coordinator: "t1", standing: "s" });
  expect(m).toContain("任务 id：S");
});
