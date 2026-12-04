import { describe, expect, test } from "bun:test";
import { parseConfig, resolveRole, resolveSkills } from "./config";

const GLOBAL = `
[defaults]
max_parallel = 4
max_attempts = 3
landing = "stack"
worktree_dir = "../{repo}-{task}"
branch = "orch/{run}/{task}"
command = "claude-login --effort high"

[implementer]
rules = "implementer"
skills = ["ub-mode"]
optional_skills = ["architect"]
worktree = "branch"

[reviewer]
rules = "reviewer"
skills = ["blast-radius", "principle-prove-it-works"]
command = "opencode --standalone --auto"
worktree = "detached"

[coordinator]
skills = ["show-me-your-work"]
`;

describe("parseConfig", () => {
  test("project file overrides keys and replaces lists whole", () => {
    const cfg = parseConfig(GLOBAL, `
[defaults]
max_parallel = 2
[reviewer]
skills = ["code-review"]
`);
    expect(cfg.defaults.max_parallel).toBe(2);
    expect(cfg.defaults.max_attempts).toBe(3);
    expect(cfg.roles.reviewer.skills).toEqual(["code-review"]);
    expect(cfg.roles.reviewer.command).toBe("opencode --standalone --auto");
  });

  test("works without a project file", () => {
    expect(parseConfig(GLOBAL, null).roles.implementer.skills).toEqual(["ub-mode"]);
  });

  test("a misspelled key is an error naming the key", () => {
    expect(() => parseConfig(GLOBAL, "[reviewer]\nskils = []")).toThrow("reviewer.skils");
  });

  test("a bad landing value is an error", () => {
    expect(() => parseConfig(GLOBAL, '[defaults]\nlanding = "yolo"')).toThrow("landing");
  });

  test("a project file can add a new role that names its rules", () => {
    const cfg = parseConfig(GLOBAL, '[docs]\nrules = "implementer"\nskills = []\nworktree = "branch"');
    expect(cfg.roles.docs.rules).toBe("implementer");
  });

  test("a role without rules is an error", () => {
    expect(() => parseConfig(GLOBAL, "[docs]\nskills = []")).toThrow("docs.rules");
  });
});

describe("resolveRole", () => {
  test("a role without its own command uses the default command", () => {
    expect(resolveRole(parseConfig(GLOBAL, null), "implementer").command).toBe("claude-login --effort high");
  });

  test("an unknown role is an error listing the known ones", () => {
    expect(() => resolveRole(parseConfig(GLOBAL, null), "tester")).toThrow("implementer, reviewer");
  });
});

describe("resolveSkills", () => {
  const exists = (have: string[]) => (p: string) => have.includes(p);

  test("project skill wins over global skill", () => {
    const r = resolveSkills(["tdd"], "/repo", "/home", exists(["/repo/.claude/skills/tdd/SKILL.md", "/home/.claude/skills/tdd/SKILL.md"]));
    expect(r).toEqual({ paths: ["/repo/.claude/skills/tdd/SKILL.md"], missing: [] });
  });

  test("falls back to the global skill", () => {
    const r = resolveSkills(["ub-mode"], "/repo", "/home", exists(["/home/.claude/skills/ub-mode/SKILL.md"]));
    expect(r.paths).toEqual(["/home/.claude/skills/ub-mode/SKILL.md"]);
  });

  test("reports every missing skill", () => {
    const r = resolveSkills(["a", "b"], "/repo", "/home", exists([]));
    expect(r.missing).toEqual(["a", "b"]);
  });
});
