import { expect, test } from "bun:test";
import { buildMessage } from "./message";

test("message carries rules, skill paths, brief, report target and standing orders in order", () => {
  const m = buildMessage({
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
  const m = buildMessage({ rules: "r", skills: [], brief: "b", reportPath: "p", coordinator: "t", standing: "s" });
  expect(m).toContain("（无）");
});
