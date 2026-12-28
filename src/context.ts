import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseConfig, resolveSkills, type Config, type Role } from "./config";
import { Exit } from "./errors";
import { parsePlan, parseUnits, type Plan, type Unit } from "./plan";
import { existingFiles, runAt, type Place } from "./remote";
import { loadState, storeDir } from "./state";
import { must } from "./sys";

// 各个命令共用的：报错退出、读配置、读计划和任务清单。

export const SKILL_DIR = resolve(import.meta.dir, "..");
export const HOME = homedir();

export function repoRoot(): string {
  return must(["git", "rev-parse", "--show-toplevel"]);
}

export const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** 语法错了的先报出来：合并时再报，就说不清是哪个文件。 */
function tomlText(path: string): string {
  const text = readFileSync(path, "utf8");
  try {
    Bun.TOML.parse(text);
  } catch (e) {
    throw new Exit("BAD_CONFIG", `${path} 不是合法的 TOML：${e instanceof Error ? e.message : String(e)}`);
  }
  return text;
}

export function loadConfig(repo: string): Config {
  const project = `${repo}/.orch.toml`;
  return parseConfig(tomlText(`${SKILL_DIR}/roles.toml`), existsSync(project) ? tomlText(project) : null);
}

export function need(value: string | undefined, what: string): string {
  if (!value) throw new Exit("BAD_ARGS", `缺少参数：${what}`);
  return value;
}

export function skillsAt(place: Place, names: readonly string[]) {
  const candidates = names.flatMap((n) => [`${place.repo}/.claude/skills/${n}/SKILL.md`, `${place.home}/.claude/skills/${n}/SKILL.md`]);
  return resolveSkills(names, place.repo, place.home, existingFiles(place, candidates));
}

export const planProblems = (path: string, problems: readonly string[], next: string): string => [`计划 ${path} 有 ${problems.length} 处问题，${next}：`, ...problems.map((p) => `  - ${p}`)].join("\n");

/** 读并校验 .orch/<run>/plan.toml。每次用都重新校验：协调者可能 orch plan 之后又改了它。 */
export function loadPlan(repo: string, runName: string): Plan {
  const path = `${storeDir(repo, runName)}/plan.toml`;
  if (!existsSync(path)) {
    // 编排名打错了，别让人去给它写计划
    loadState(repo, runName);
    throw new Exit("NO_PLAN", `没有找到计划 ${path}：把任务写进这个文件（格式见 references/store.md），运行 orch plan ${runName}`);
  }
  const parsed = parsePlan(readFileSync(path, "utf8"), loadConfig(repo).roles);
  if ("problems" in parsed) throw new Exit("BAD_PLAN", planProblems(path, parsed.problems, `改完运行 orch plan ${runName}`));
  return parsed.plan;
}

export const unitsText = (repo: string, runName: string): string => {
  const path = `${storeDir(repo, runName)}/units.tsv`;
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** standing.md 顶上的 STOP 那一行；没有就是空。 */
export function stopLine(repo: string, runName: string): string | undefined {
  const path = `${storeDir(repo, runName)}/standing.md`;
  return existsSync(path) ? /^\s*(STOP:.*)/.exec(readFileSync(path, "utf8"))?.[1]?.trim() : undefined;
}

export const loadUnits = (repo: string, runName: string): Unit[] => parseUnits(unitsText(repo, runName));

/** 把提交号在这里写成全长；不是这台仓库里的提交返回 undefined。end-of-options：提交号出自模型，不能被当成选项。 */
export function fullShaAt(place: Place, sha: string): string | undefined {
  const r = runAt(place, ["git", "-C", place.repo, "rev-parse", "--verify", "--quiet", "--end-of-options", `${sha}^{commit}`]);
  return r.code === 0 ? r.out : undefined;
}

/** 评审类的角色：结果按评审判定，任务跟着它的结论走。只写了守则、没写 result 的自定义角色也算。 */
export const isReview = (role: Pick<Role, "rules" | "result">): boolean => role.result === "review" || role.rules === "reviewer";

export const readOnlyIn = (cfg: Config) => (role: string): boolean => cfg.roles[role]?.read_only ?? false;
