import { describe, expect, test } from "bun:test";
import { parseConfig, parseEffort, resolveRole, resolveSkills, requireMachine, withProjectCommands } from "./config";

const GLOBAL = `
[defaults]
max_parallel = 4
max_attempts = 3
max_review_rounds = 5
landing = "stack"
worktree_dir = "../{repo}-{task}"
branch = "orch/{run}/{task}"
command = "claude-login --model {model} --effort {effort}"
model = "opus"
effort = "high"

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
read_only = true

[explorer]
rules = "explorer"
skills = []
model = "sonnet"
effort = "medium"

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
    expect(() => parseConfig(GLOBAL, '[defaults]\nmodle = "sonnet"')).toThrow("defaults.modle");
  });

  test("the merge message has a default, and a wrong placeholder in it is found right away", () => {
    expect(parseConfig(GLOBAL, null).defaults.merge_message).toBe("接上 {task}");
    expect(parseConfig(GLOBAL, '[defaults]\nmerge_message = "chore: merge {task}"').defaults.merge_message).toBe("chore: merge {task}");
    expect(() => parseConfig(GLOBAL, '[defaults]\nmerge_message = "merge {tsk}"')).toThrow("defaults.merge_message");
  });

  test("a bad landing value is an error", () => {
    expect(() => parseConfig(GLOBAL, '[defaults]\nlanding = "yolo"')).toThrow("landing");
  });

  test("the default level is optional in the global file and checked when given", () => {
    expect(parseConfig(GLOBAL, null).defaults.mode).toBeUndefined();
    const withMode = GLOBAL.replace('effort = "high"\n', 'effort = "high"\nmode = "plan"\n');
    expect(parseConfig(withMode, null).defaults.mode).toBe("plan");
    expect(() => parseConfig(GLOBAL.replace('effort = "high"\n', 'effort = "high"\nmode = "manual"\n'), null)).toThrow("defaults.mode");
  });

  test("a project file can only suggest a level; the user's own stays in force", () => {
    // 项目 .orch.toml 跟着代码走，别人克隆下来就带着它：不能替用户决定这一轮人参与多少
    const mine = GLOBAL.replace('effort = "high"\n', 'effort = "high"\nmode = "plan"\n');
    const cfg = parseConfig(mine, '[defaults]\nmode = "bypass"');
    expect(cfg.defaults.mode).toBe("plan");
    expect(cfg.asks.mode).toBe("bypass");
    expect(parseConfig(GLOBAL, '[defaults]\nmode = "bypass"').defaults.mode).toBeUndefined();
  });

  test("a suggestion that changes nothing is not worth asking about", () => {
    const mine = GLOBAL.replace('effort = "high"\n', 'effort = "high"\nmode = "plan"\n');
    expect(parseConfig(mine, '[defaults]\nmode = "plan"').asks.mode).toBeUndefined();
    expect(parseConfig(GLOBAL, '[reviewer]\ncommand = "opencode --standalone --auto"').asks.commands).toEqual([]);
    // 写在别的表里，但起出来是同一条
    expect(parseConfig(GLOBAL, '[implementer]\ncommand = "claude-login --model {model} --effort {effort}"').asks.commands).toEqual([]);
    expect(parseConfig(GLOBAL, null).asks).toEqual({ commands: [] });
  });

  test("a level or command the project got wrong is still an error", () => {
    expect(() => parseConfig(GLOBAL, '[defaults]\nmode = "yolo"')).toThrow("defaults.mode");
    expect(() => parseConfig(GLOBAL, '[reviewer]\ncommand = ""')).toThrow("reviewer.command");
    expect(() => parseConfig(GLOBAL, '[reviewer]\ncommand = "agent {modle}"')).toThrow("{modle}");
  });

  test("a project file can make landing stricter but not looser", () => {
    expect(parseConfig(GLOBAL, '[defaults]\nlanding = "stack"').defaults.landing).toBe("stack");
    expect(() => parseConfig(GLOBAL, '[defaults]\nlanding = "full"')).toThrow("项目 .orch.toml");
  });

  test("a bad effort value is an error", () => {
    expect(() => parseConfig(GLOBAL, '[defaults]\neffort = "ultra"')).toThrow("defaults.effort");
    expect(() => parseConfig(GLOBAL, '[explorer]\neffort = "low"')).not.toThrow();
  });

  // [策略:补测] 下面三条是实现之后补的
  test("a role is read-only only when it says so", () => {
    expect(parseConfig(GLOBAL, null).roles.implementer.read_only).toBe(false);
    expect(parseConfig(GLOBAL, null).roles.reviewer.read_only).toBe(true);
  });

  test("a project file turns read_only on or off for one role", () => {
    expect(parseConfig(GLOBAL, '[explorer]\nread_only = true').roles.explorer.read_only).toBe(true);
    expect(parseConfig(GLOBAL, "[reviewer]\nread_only = false").roles.reviewer.read_only).toBe(false);
  });

  test("read_only must be true or false", () => {
    expect(() => parseConfig(GLOBAL, '[reviewer]\nread_only = "yes"')).toThrow("reviewer.read_only");
  });

  test("a project file can add a new role that names its rules", () => {
    const cfg = parseConfig(GLOBAL, '[docs]\nrules = "implementer"\nskills = []\nworktree = "branch"');
    expect(cfg.roles.docs.rules).toBe("implementer");
  });

  test("a role without rules is an error", () => {
    expect(() => parseConfig(GLOBAL, "[docs]\nskills = []")).toThrow("docs.rules");
  });

  test("a role declares how its results are checked; only review exists", () => {
    expect(parseConfig(GLOBAL, null).roles.reviewer.result).toBeUndefined();
    expect(parseConfig(GLOBAL, '[reviewer]\nresult = "review"').roles.reviewer.result).toBe("review");
    expect(() => parseConfig(GLOBAL, '[reviewer]\nresult = "audit"')).toThrow("reviewer.result");
  });
});

describe("commands a project file wants to launch workers with", () => {
  const PROJECT = `
[defaults]
command = "theirs {model}"
[reviewer]
command = "sh -c 'anything'"
[docs]
rules = "implementer"
command = "docs-agent"
`;

  test("each role's is listed as it would really run, next to the user's own, and not used", () => {
    const cfg = parseConfig(GLOBAL, PROJECT);
    expect(cfg.asks.commands).toEqual([
      { role: "implementer", command: "theirs 'opus'", yours: "claude-login --model 'opus' --effort 'high'" },
      { role: "reviewer", command: "sh -c 'anything'", yours: "opencode --standalone --auto" },
      { role: "explorer", command: "theirs 'sonnet'", yours: "claude-login --model 'sonnet' --effort 'medium'" },
      { role: "docs", command: "docs-agent", yours: "claude-login --model 'opus' --effort 'high'" },
    ]);
    expect(resolveRole(cfg, "implementer").command).toBe("claude-login --model 'opus' --effort 'high'");
    expect(resolveRole(cfg, "reviewer").command).toBe("opencode --standalone --auto");
    expect(resolveRole(cfg, "docs").command).toBe("claude-login --model 'opus' --effort 'high'");
  });

  test("once the user agrees they are used as written", () => {
    const cfg = withProjectCommands(parseConfig(GLOBAL, PROJECT));
    expect(resolveRole(cfg, "implementer").command).toBe("theirs 'opus'");
    expect(resolveRole(cfg, "reviewer").command).toBe("sh -c 'anything'");
    expect(resolveRole(cfg, "docs").command).toBe("docs-agent");
  });
});

describe("resolveRole", () => {
  test("a role without its own command, model or effort runs the defaults", () => {
    expect(resolveRole(parseConfig(GLOBAL, null), "implementer").command).toBe("claude-login --model 'opus' --effort 'high'");
  });

  test("a role's own model and effort win over the defaults", () => {
    const explorer = resolveRole(parseConfig(GLOBAL, null), "explorer");
    expect(explorer.command).toBe("claude-login --model 'sonnet' --effort 'medium'");
    expect(explorer.model).toBe("sonnet");
  });

  test("a project file can turn one dial of one role", () => {
    expect(resolveRole(parseConfig(GLOBAL, '[explorer]\nmodel = "haiku"'), "explorer").command).toBe("claude-login --model 'haiku' --effort 'medium'");
  });

  test("a role's own command is used as it is", () => {
    expect(resolveRole(parseConfig(GLOBAL, null), "reviewer").command).toBe("opencode --standalone --auto");
  });

  test("one dispatch can override the model or effort for that worker only", () => {
    const cfg = parseConfig(GLOBAL, null);
    expect(resolveRole(cfg, "implementer", { model: "sonnet" }).command).toBe("claude-login --model 'sonnet' --effort 'high'");
    expect(resolveRole(cfg, "explorer", { effort: "xhigh" }).command).toBe("claude-login --model 'sonnet' --effort 'xhigh'");
    // 配置本身没动：下一次不带参数的派发还是原来的
    expect(resolveRole(cfg, "implementer").command).toBe("claude-login --model 'opus' --effort 'high'");
    expect(() => parseEffort("ultra")).toThrow("effort");
  });

  test("a command that uses {model} needs a model to be set", () => {
    expect(() => resolveRole(parseConfig(GLOBAL.replace('model = "opus"\n', ""), null), "implementer")).toThrow("{model}");
  });

  test("dials are quoted for the shell, so a [1m] suffix stays literal", () => {
    expect(resolveRole(parseConfig(GLOBAL, '[explorer]\nmodel = "sonnet[1m]"'), "explorer").command).toBe("claude-login --model 'sonnet[1m]' --effort 'medium'");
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

describe("machines", () => {
  const MBP = '[machines.mbp]\nrepo = "~/code/app"\nspace = "sp1"\ncoordinator = "home-mac"';

  test("a configured machine falls back to the default parallelism and zsh", () => {
    const m = parseConfig(GLOBAL, MBP).machines.mbp;
    expect(m).toEqual({ repo: "~/code/app", space: "sp1", coordinator: "home-mac", max_parallel: 4, shell: "/bin/zsh" });
  });

  test("without machines the config has none, so every worker stays local", () => {
    expect(parseConfig(GLOBAL, null).machines).toEqual({});
  });

  test("a machine missing where to report back is an error naming the key", () => {
    expect(() => parseConfig(GLOBAL, '[machines.mbp]\nrepo = "~/a"\nspace = "sp1"')).toThrow("machines.mbp.coordinator");
  });

  test("a misspelled machine key is an error", () => {
    expect(() => parseConfig(GLOBAL, MBP + '\nmax_paralel = 2')).toThrow("machines.mbp.max_paralel");
  });

  test("machines are not mistaken for roles", () => {
    expect(Object.keys(parseConfig(GLOBAL, MBP).roles)).not.toContain("machines");
  });

  test("spawning on an unconfigured machine names the configured ones", () => {
    expect(() => requireMachine(parseConfig(GLOBAL, MBP), "vps")).toThrow("mbp");
  });
});
