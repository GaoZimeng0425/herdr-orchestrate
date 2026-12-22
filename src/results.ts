import { statSync } from "node:fs";

/** 结果文件按「这个角色第几次起 worker」分开存：评审每轮都是新 worker，旧做法同一路径会被下一轮覆盖。 */
export function resultName(task: string, role: string, attempt: number): string {
  return `${task}-${role}-${attempt}.json`;
}

const legacyName = (task: string, role: string) => `${task}-${role}.json`;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function numbered(task: string, role: string, files: readonly string[]): { name: string; n: number }[] {
  const re = new RegExp(`^${escape(task)}-${escape(role)}-(\\d+)\\.json$`);
  return files.flatMap((f) => {
    const m = re.exec(f);
    return m ? [{ name: f, n: Number(m[1]) }] : [];
  });
}

/**
 * 该读哪个结果文件。知道最新 worker 是第几次时只认那一份：它还没写就是没写，不拿上一轮的冒充。
 * 只有本任务这个角色一份带轮次的都没有时，才认升级前的无轮次旧文件。
 */
export function pickResult(task: string, role: string, latestAttempt: number | undefined, files: readonly string[]): string | undefined {
  const rounds = numbered(task, role, files);
  const legacy = rounds.length === 0 && files.includes(legacyName(task, role)) ? legacyName(task, role) : undefined;
  if (latestAttempt !== undefined) {
    const want = resultName(task, role, latestAttempt);
    return files.includes(want) ? want : legacy;
  }
  const newest = rounds.sort((a, b) => b.n - a.n)[0];
  return newest?.name ?? legacy;
}

/** brief 里自己写结果路径会和 REPORT 段的路径并存，worker 不知道写哪个。 */
export function foreignResultPaths(brief: string): string[] {
  return [...new Set(brief.match(/results\/[^\s`'"()]+\.json/g) ?? [])];
}

/** 这份结果是不是欠账之后写的。只看内容不行：重跑一遍，写出来可能一字不差。 */
export const writtenSince = (path: string, owes: number | undefined): boolean => owes === undefined || statSync(path).mtimeMs >= owes;
