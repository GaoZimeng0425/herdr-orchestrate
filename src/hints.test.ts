import { expect, test } from "bun:test";
import { parseConfig } from "./config";
import { hintsFor } from "./hints";

const config = (implementer: string, reviewer: string) => parseConfig(`
[defaults]
max_parallel = 4
max_attempts = 3
max_review_rounds = 5
landing = "stack"
worktree_dir = "../{repo}-{task}"
branch = "orch/{run}/{task}"
command = "${implementer}"
[implementer]
rules = "implementer"
[explorer]
rules = "explorer"
read_only = true
command = "opencode"
[reviewer]
rules = "reviewer"
read_only = true
result = "review"
command = "${reviewer}"
`, null);

test("the same agent writing and reviewing gets a suggestion, whatever its flags", () => {
  const hints = hintsFor(config("claude-login --model opus", "claude-login --model sonnet"));
  expect(hints).toHaveLength(1);
  expect(hints[0]).toContain("claude-login");
  expect(hints[0]).toContain("[reviewer]");
  expect(hintsFor(config("claude-login", "X=1 /usr/local/bin/claude-login --auto"))).toHaveLength(1);
});

test("a reviewer on another agent needs no suggestion", () => {
  expect(hintsFor(config("claude-login --model opus", "opencode --auto"))).toEqual([]);
});
