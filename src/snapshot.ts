import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { mustAt, type Place } from "./remote";
import type { Snapshot } from "./state";
import { must } from "./sys";

// 目录快照：只读角色起跑时和交结果时各拍一份，对不上就是它改了东西。
// 看不见的两类：本来就没提交的文件又改了内容（状态行没变），以及被 .gitignore 忽略的文件。

/** HEAD 加上没提交的改动清单。一次调用取完：远程每次 hc exec 都是一个来回。 */
export function snapshotAt(place: Place, dir: string): Snapshot {
  const out = mustAt(place, ["sh", "-c", 'git -C "$1" rev-parse HEAD && echo --- && git --no-optional-locks -c core.quotePath=false -C "$1" status --porcelain', "_", dir]);
  const i = out.indexOf("\n---");
  const dirty = out.slice(i + 5);
  return { head: out.slice(0, i), dirty: dirty ? dirty.split("\n") : [] };
}

/** 没提交的内容的指纹：已跟踪文件的改动，加上每个没跟踪（也没被忽略）的文件。补上快照看不见的第一类；只用在本机。 */
export function contentAt(dir: string): string {
  const git = (...args: string[]) => must(["git", "-C", dir, "--no-optional-locks", ...args]);
  const files = git("ls-files", "-z", "--others", "--exclude-standard").split("\0").filter(Boolean).sort();
  const hashes = files.map((f) => {
    const at = lstatSync(`${dir}/${f}`, { throwIfNoEntry: false });
    return `${f} ${at?.isFile() ? Bun.hash(readFileSync(`${dir}/${f}`)) : at?.isSymbolicLink() ? readlinkSync(`${dir}/${f}`) : ""}`;
  });
  return Bun.hash([git("diff", "HEAD", "--binary", "--no-ext-diff"), ...hashes].join("\n")).toString(36);
}

export interface SnapshotDiff {
  readonly headFrom: string;
  readonly headTo: string;
  /** worker 跑的过程中新出现的改动 */
  readonly appeared: readonly string[];
  /** 起跑时有、交结果时没了的改动 */
  readonly vanished: readonly string[];
}

/** 两份快照一样时返回空，不一样时返回差别。 */
export function diffSnapshots(before: Snapshot, after: Snapshot): SnapshotDiff | undefined {
  const appeared = after.dirty.filter((line) => !before.dirty.includes(line));
  const vanished = before.dirty.filter((line) => !after.dirty.includes(line));
  if (before.head === after.head && appeared.length === 0 && vanished.length === 0) return undefined;
  return { headFrom: before.head, headTo: after.head, appeared, vanished };
}
