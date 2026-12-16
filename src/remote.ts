import { existsSync } from "node:fs";
import { run, must, json } from "./sys";
import { expandHome, onMachine } from "./machine";
import { requireMachine, type Config } from "./config";

/** worker 落在哪台：本机，或配置里的某台机器。git、文件检查都经它执行。 */
export interface Place {
  readonly machine?: string;
  readonly repo: string;
  readonly home: string;
  readonly space?: string;
  readonly shell?: string;
  /** 协调者机器在那台的名字（worker 回报、回写结果用） */
  readonly via?: string;
}

export function placeFor(cfg: Config, localRepo: string, localHome: string, machine: string | undefined): Place {
  if (!machine) return { repo: localRepo, home: localHome };
  const m = requireMachine(cfg, machine);
  const home = must(onMachine(machine, ["printenv", "HOME"], 30));
  return { machine, repo: expandHome(m.repo, home), home, space: m.space, shell: m.shell, via: m.coordinator };
}

export function runAt(place: Place, argv: readonly string[]) {
  return run(onMachine(place.machine, argv));
}

export function mustAt(place: Place, argv: readonly string[]): string {
  return must(onMachine(place.machine, argv));
}

/** 一次调用查完一批路径：远程每次 hc exec 都是一个来回。 */
export function existingFiles(place: Place, paths: readonly string[]): (path: string) => boolean {
  if (!place.machine) return existsSync;
  if (paths.length === 0) return () => false;
  const found = new Set(mustAt(place, ["sh", "-c", 'for f; do [ -e "$f" ] && echo "$f"; done; true', "_", ...paths]).split("\n"));
  return (p) => found.has(p);
}

interface MachineLs { machines: { name: string; state: string }[] }

/** orch config 用：逐台核对连通、仓库、回报路径和 Herdr 空间，返回问题清单。 */
export function checkMachine(cfg: Config, name: string, spaces: readonly string[]): string[] {
  const m = requireMachine(cfg, name);
  const here = json<MachineLs>(["hc", "machine", "ls", "--json"]).machines.find((x) => x.name === name);
  if (!here) return [`${name}：hc machine ls 里没有这台，先 hc machine add`];
  if (here.state !== "connected") return [`${name}：hc 连接状态是 ${here.state}`];
  const place = placeFor(cfg, "", "", name);
  const problems: string[] = [];
  if (runAt(place, ["test", "-d", `${place.repo}/.git`]).code !== 0 && runAt(place, ["test", "-f", `${place.repo}/.git`]).code !== 0) {
    problems.push(`${name}：repo ${place.repo} 不是 git 仓库`);
  }
  const back = json<MachineLs>(onMachine(name, [m.shell, "-lc", "hc machine ls --json"])).machines.find((x) => x.name === m.coordinator);
  if (!back) problems.push(`${name}：那台的 hc machine ls 里没有 ${m.coordinator}，worker 回报不了`);
  if (!spaces.includes(`${name}/${m.space}`)) problems.push(`${name}：Herdr 里没有空间 ${name}/${m.space}（herdr-app ls 查 id，或 herdr-app do space.new --machine ${name} 新建）`);
  return problems;
}
