// 修复打转的探测。修了几轮还不过的任务，多半是原 worker 已经修不动了：每轮改一点又绕回去，或者干脆没动。
// 这里只认两种一眼能看出的事实，不猜原因：代码和之前某一轮完全一样，或者要修的条目和上一轮一模一样。

/** 一轮评审留下的两样东西，用来和别的轮次比。旧账本没记 tree、或那轮的结果读不到，对应的就是空串。 */
export interface Round {
  /** 被评审提交的 tree */
  readonly tree: string;
  /** 这轮要修的条目（blocker 和 major）的指纹 */
  readonly fingerprint: string;
}

/** stagnation：要修的条目原地不动；oscillation：代码又绕回了第 round 轮的样子 */
export type Loop = { readonly kind: "stagnation"; readonly round: number } | { readonly kind: "oscillation"; readonly round: number };

/** current 是最新一轮，earlier 是它之前的各轮，按先后排。看不出打转时返回空。 */
export function detectLoop(earlier: readonly Round[], current: Round): Loop | undefined {
  if (current.tree !== "") {
    const same = earlier.findIndex((r) => r.tree === current.tree);
    if (same >= 0) return { kind: "oscillation", round: same + 1 };
  }
  if (current.fingerprint !== "") {
    const last = earlier.at(-1);
    if (last?.fingerprint === current.fingerprint) return { kind: "stagnation", round: earlier.length };
  }
  return undefined;
}
