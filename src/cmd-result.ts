import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { Args } from "./args";
import { resolveRole, type Config } from "./config";
import { Exit, HOME, fullShaAt, isReview, loadConfig, need, readOnlyIn, repoRoot } from "./context";
import { fixingConflicts } from "./gate";
import { unitRow, type Conclusion, type UnitRow } from "./ledger";
import { detectLoop, type Round } from "./loop";
import { MARKS, acceptTask, acceptable, changesCode, markTask, recordResult, type Mark, type Recorded } from "./record";
import { placeFor, runAt } from "./remote";
import { pickResult, resultName } from "./results";
import { reviewProblems } from "./review";
import { diffSnapshots, snapshotAt } from "./snapshot";
import { currentWorkers, loadState, storeDir, type RunState, type Snapshot, type Worker } from "./state";
import { fixFingerprint, judgeReview, resultProblem, type Judgement, type Review } from "./verdict";
import { showStage } from "./window";

// 收结果：核对、判结论、记账，以及协调者自己的确认和改判。

/** 远程 worker 忘了用 hc file write 时，结果会落在它自己那台；在这里拦下，不让协调者误判为没交。 */
export function cmdResult(args: Args): void {
  const { pos } = args;
  const [runName, task, roleName] = [need(pos[0], "run"), need(pos[1], "task"), need(pos[2], "role")];
  const repo = repoRoot();
  const s = loadState(repo, runName);
  const dir = `${storeDir(repo, runName)}/results`;
  const w = [...(s.tasks[task]?.workers ?? [])].reverse().find((x) => x.role === roleName);
  const found = pickResult(task, roleName, w?.attempt, existsSync(dir) ? readdirSync(dir) : []);
  if (found) {
    const text = readFileSync(`${dir}/${found}`, "utf8");
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new Exit(1, `结果文件不是合法 JSON：${dir}/${found}`); }
    // 先看格式：task 对得上、outcome 是规定的取值；评审类的角色（守则是 reviewer.md）结果里带 verdict 和 findings，也先看格式。
    // 格式不对的只让它改格式、不改动结论，所以这一层放在最前面
    const cfg = loadConfig(repo);
    const role = resolveRole(cfg, roleName);
    const problem = resultProblem(parsed, task);
    const review = !problem && isReview(role) ? judgeReview(parsed as Record<string, unknown>) : undefined;
    const bad = problem ?? (typeof review === "string" ? review : undefined);
    if (bad) {
      throw new Exit(1, [`结果文件格式不对：${dir}/${found}`, bad, `让这个 worker 按守则里的结果文件格式重写，结论不变只改格式：hc send ${w?.address ?? "<它的地址>"} "${task} 指令: 结果文件格式不对，见 ${dir}/${found}"`].join("\n"));
    }
    // 再看内容：按评审校验的角色（result = "review"）对照它起跑时附上的验收点逐条核对，不合格的不能拿来判结论，打回重评。
    // 升级前起的评审 worker 没附验收点（账本里没有这一项），它的结果内容不查，和升级前一样
    if (w?.acceptance && role.result === "review") {
      const place = placeFor(cfg, repo, HOME, w.machine);
      const problems = reviewProblems(parsed, { acceptance: w.acceptance, sha: w.sha, fullSha: (sha) => fullShaAt(place, sha) });
      if (problems.length > 0) {
        throw new Exit(1, [
          `评审结果不合格，不能拿它裁定（${found}）：`,
          ...problems.map((x) => `- ${x}`),
          `打回重评：orch spawn ${runName} ${task} ${roleName} --sha ${w.sha?.slice(0, 12) ?? "<提交>"} --task-brief <任务 brief> --brief <新的评审 brief>`,
        ].join("\n"));
      }
    }
    process.stdout.write(text.endsWith("\n") ? text : text + "\n");
    const read = { runName, task, roleName, w, found, text, parsed: parsed as Record<string, unknown>, review: typeof review === "string" ? undefined : review };
    const touched = readonlyProblem(task, roleName, w);
    if (touched) {
      // 结论先不用，但要留一条：确认目录是别人动的以后，协调者靠它 orch accept
      const r = settle(repo, cfg, s, read, touched.conclusion);
      throw new Exit(4, r?.conclusion ? `${touched.message}\n确认是别人改的、评审也没有要修的，运行 orch accept ${runName} ${task} --reason "<谁改的>" 才算通过` : touched.message);
    }
    const recorded = settle(repo, cfg, s, read, undefined);
    if (review && typeof review !== "string") {
      printReview(review, runName, task, found, w?.acceptance ?? [], s.tracked ?? false, recorded?.conclusion);
      printRecorded(recorded, runName, task);
      if (recorded?.moved && recorded.state === "fixing") fixingConflicts(repo, runName, cfg, task).forEach((line) => process.stdout.write(`${line}\n`));
      // 要修的结论出来后，看它是不是在打转、是不是到了轮数上限；是就退出 6，让协调者换做法
      if (review.judgement === "fix") fixLoopCheck(s, task, roleName, review, dir);
    } else {
      printRecorded(recorded, runName, task);
      const row = recorded ? unitRow(readFileSync(`${storeDir(repo, runName)}/units.tsv`, "utf8"), task) : undefined;
      const research = row !== undefined && !changesCode(s, row.role ?? "", task, readOnlyIn(cfg));
      if (research && (parsed as Record<string, unknown>).outcome === "succeeded") process.stdout.write(`没有评审这一步：抽查出处以后运行 orch accept ${runName} ${task} --reason "<抽查了什么>"\n`);
    }
    return;
  }
  const path = `${dir}/${w ? resultName(task, roleName, w.attempt) : `${task}-${roleName}-<轮次>.json`}`;
  const strayAt = w?.machine && runAt(placeFor(loadConfig(repo), repo, HOME, w.machine), ["test", "-f", path]).code === 0;
  const hint = strayAt
    ? `它写到了 ${w.machine} 本地的同名路径。让它补写：hc send ${w.address} "${task} 指令: 结果文件要用 hc file write --on <协调者机器> 写回协调者机器，见 REPORT"`
    : "worker 还没写；hc read 看它的屏幕";
  throw new Exit(1, `结果文件不在本机：${path}\n${hint}`);
}

interface ReadResult {
  readonly runName: string;
  readonly task: string;
  readonly roleName: string;
  readonly w: Worker | undefined;
  readonly found: string;
  readonly text: string;
  readonly parsed: Record<string, unknown>;
  readonly review: Review | undefined;
}

/** 把读到的结果记进账本。旧账本（没有 tracked）不记，返回空。override 是判定之外的结论，盖过评审自己的。 */
function settle(repo: string, cfg: Config, s: RunState, r: ReadResult, override: Conclusion | undefined): (Recorded & { readonly conclusion?: Conclusion }) | undefined {
  if (!s.tracked || !r.w) return undefined;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const sha = r.w.sha ?? str(r.parsed.head_sha);
  const judged = r.review && r.review.judgement !== "failed" && r.parsed.outcome === "succeeded" ? r.review.judgement : undefined;
  const conclusion = judged === undefined ? undefined : override ?? conclusionFor(repo, cfg, s, r, judged, sha);
  const recorded = recordResult(repo, r.runName, r.w, {
    task: r.task, role: r.roleName, file: r.found, text: r.text, failed: r.parsed.outcome === "failed",
    ...(conclusion ? { verdict: { conclusion, depth: str(r.parsed.verdict), sha } } : {}),
    ...(readOnlyIn(cfg)(r.roleName) ? {} : { branch: str(r.parsed.branch) }),
  });
  if (recorded.moved) showStage(s, r.task, recorded.state === "verified" ? "done" : `修复 #${r.w.attempt}`);
  return { ...recorded, conclusion: recorded.conclusion ?? conclusion };
}

/** 评审的判定只对它评的那个提交算数。要修的不用查：反正要改。没人改过代码的任务没有分支可查。 */
function conclusionFor(repo: string, cfg: Config, s: RunState, r: ReadResult, judged: Exclude<Judgement, "failed">, sha: string): Conclusion {
  const row = unitRow(readFileSync(`${storeDir(repo, r.runName)}/units.tsv`, "utf8"), r.task);
  if (judged === "fix" || !row || !changesCode(s, row.role ?? "", r.task, readOnlyIn(cfg))) return judged;
  const branch = branchAt(cfg, s, r.task, row, sha);
  if (branch === "moved") return "stale";
  return branch === "unknown" && judged === "pass" ? "unchecked" : judged;
}

/** 分支最新的提交是不是评审的那个。到实现者那台去查：评审可能起在另一台，那台的分支是旧的。 */
function branchAt(cfg: Config, s: RunState, task: string, row: UnitRow, sha: string): "same" | "moved" | "unknown" {
  const owner = s.tasks[task]?.workers.find((w) => w.address === row.terminal);
  const head = row.branch ? fullShaAt(placeFor(cfg, s.repo, HOME, owner?.machine), `refs/heads/${row.branch}`) : undefined;
  if (head === undefined) return "unknown";
  return head === sha ? "same" : "moved";
}

/** 记账的结果打一行：任务现在什么状态，还差协调者做什么。 */
function printRecorded(r: (Recorded & { readonly conclusion?: Conclusion }) | undefined, runName: string, task: string): void {
  if (!r) return;
  const todo: Partial<Record<Conclusion, string>> = {
    stale: "评审之后分支上有新提交，这个结论作废：对最新的提交重新起评审",
    tainted: `评审者的目录被改过。是它改的就在干净的检出上重评；确认是别人改的，运行 orch accept ${runName} ${task} --reason "<谁改的>"`,
    unchecked: `找不到任务的分支，没法确认评的是不是最新的提交。核对以后运行 orch accept ${runName} ${task} --reason "<怎么核对的>"`,
    unverified: `补验完、或用户定了，运行 orch accept ${runName} ${task} --reason "<证据>"`,
    confirm: `确认没改行为，运行 orch accept ${runName} ${task} --reason "<为什么>"；改了就重评`,
  };
  process.stdout.write([
    `记账：${task} ${r.moved ? "改成" : "现在是"} ${r.state || "（不在 units.tsv 里）"}${r.archive ? `，结果另存在 ${r.archive}` : ""}`,
    ...(r.conclusion && todo[r.conclusion] ? [`下一步：${todo[r.conclusion]}`] : []),
  ].join("\n") + "\n");
}

/** 只读角色交了结果，看它的目录还是不是起跑时的样子。结果文件已经打出来了，对不上就返回清单。改过的（tainted）不能再信；只是读不了的（unchecked），读得到了再查。 */
function readonlyProblem(task: string, role: string, w: Worker | undefined): { readonly conclusion: "tainted" | "unchecked"; readonly message: string } | undefined {
  if (!w?.snapshot) return undefined;
  let after: Snapshot;
  try {
    after = snapshotAt(placeFor(loadConfig(repoRoot()), "", "", w.machine), w.worktree);
  } catch (e) {
    return { conclusion: "unchecked", message: [`任务 ${task} 的 ${role} 是只读角色，但它的目录现在读不了，没法核对它改没改东西，这份结论先别用。`, `目录：${w.worktree}`, `原因：${e instanceof Error ? e.message : String(e)}`].join("\n") };
  }
  const diff = diffSnapshots(w.snapshot, after);
  if (!diff) return undefined;
  return { conclusion: "tainted", message: [
    `任务 ${task} 的 ${role} 是只读角色，但它的目录和起跑时不一样，这份结论先别用。`,
    `目录：${w.worktree}`,
    ...(diff.headFrom !== diff.headTo ? [`HEAD：${diff.headFrom} → ${diff.headTo}`] : []),
    ...(diff.appeared.length > 0 ? [`跑的过程中新出现：${diff.appeared.join("、")}`] : []),
    ...(diff.vanished.length > 0 ? [`起跑时有、现在没了：${diff.vanished.join("、")}`] : []),
    "对照这份清单：是它改的，评审结论作废，在干净的检出上重评；改动落在仓库根目录的（调研直接跑在那里），拿去问用户，不要自己还原；是别人改的，结论照常用。",
  ].join("\n") };
}

/** 之前某一轮要修的条目的指纹。那一轮没有结果文件、格式不对、或者结论不是要修，就是空：空的不参与比较。 */
function earlierFingerprint(task: string, role: string, attempt: number, dir: string): string {
  const path = `${dir}/${resultName(task, role, attempt)}`;
  if (!existsSync(path)) return "";
  try {
    const earlier = judgeReview(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>);
    return typeof earlier === "string" || earlier.judgement !== "fix" ? "" : fixFingerprint(earlier);
  } catch {
    return "";
  }
}

/** 要修的结论出来后看两件事：是不是在打转，是不是到了轮数上限。是就退出 6，协调者按 failure.md 的「修复循环」换做法。 */
function fixLoopCheck(s: RunState, task: string, roleName: string, review: Review, dir: string): void {
  const rounds = currentWorkers(s.tasks[task]).filter((w) => w.role === roleName).sort((a, b) => a.attempt - b.attempt);
  const round = (rounds.at(-1)?.attempt ?? rounds.length) - (s.tasks[task]?.reopened?.[roleName] ?? 0);
  const loop = detectLoop(
    // 同一个提交重评，上次又没得出「要修」（被环境挡住、结果不合格），不是打转：中间没有叫人修过
    rounds.slice(0, -1).map((w): Round => {
      const fingerprint = earlierFingerprint(task, roleName, w.attempt, dir);
      const askedFix = s.tracked ? w.recorded?.conclusion === "fix" : fingerprint !== "";
      return w.sha !== undefined && w.sha === rounds.at(-1)?.sha && !askedFix ? { tree: "", fingerprint: "" } : { tree: w.tree ?? "", fingerprint };
    }),
    { tree: rounds.at(-1)?.tree ?? "", fingerprint: fixFingerprint(review) },
  );
  if (round >= loadConfig(repoRoot()).defaults.max_review_rounds) {
    throw new Exit(6, `任务 ${task} 评审到上限了：这是第 ${round} 轮，max_review_rounds 就是这么多。不再派修复。剩下的要修的条目逐条裁定：值得修的另立任务，其余搁置或驳回，每条记进 decisions.tsv，并告诉用户`);
  }
  const escalate = "不要再照常派一轮修复。写一份新 brief，带上原 worker 试过什么、评审仍然要求的条目，起一个新 worker，模型升一档（orch spawn --model）；见 references/failure.md 的「修复循环」";
  if (loop?.kind === "oscillation") throw new Exit(6, `任务 ${task} 在打转：第 ${round} 轮的代码和第 ${loop.round} 轮完全一样，修了又绕回原样。${escalate}`);
  if (loop?.kind === "stagnation") throw new Exit(6, `任务 ${task} 在打转：第 ${round} 轮要修的条目和第 ${loop.round} 轮一模一样，连续两轮没动。${escalate}`);
}

/** 「第 2 条 真机上能打开」；旧账本没记验收点就只有编号。 */
function unverifiedLabel(n: number | undefined, acceptance: readonly string[]): string {
  if (n === undefined) return "（没写编号）";
  const text = acceptance[n - 1]?.replace(/\s+/g, " ");
  return text ? `第 ${n} 条 ${text}` : `第 ${n} 条`;
}

/** 评审结果后面跟一段 orch 的核对。协调者照这段行动：结论、要修的条目、留到收尾的 minor 都在这里，不用回去数 findings。 */
function printReview(review: Review, runName: string, task: string, file: string, acceptance: readonly string[], tracked: boolean, conclusion: Conclusion | undefined): void {
  const count = (sev: string) => [...review.fix, ...review.minor].filter((f) => f.severity === sev).length;
  const head: Record<Judgement, string> = { pass: "通过", fix: "要修", unverified: "有验收点没验", confirm: "待确认", blocked: "结论不算数", failed: "没评成" };
  process.stdout.write([
    `--- orch 核对 ${file} ---`,
    `结论：${conclusion !== undefined && ["stale", "unchecked", "tainted"].includes(conclusion) ? `评审说${head[review.judgement]}，但先不算数` : head[review.judgement]}。${review.why}。${!tracked && ["pass", "confirm"].includes(review.judgement) ? `${review.judgement === "confirm" ? "没改行为的，" : ""}ledger.tsv 记结论，orch stage ${runName} ${task} done。` : ""}`,
    ...(count("blocker") + count("major") + count("minor") > 0 ? [`条数：blocker ${count("blocker")}、major ${count("major")}、minor ${count("minor")}`] : []),
    ...(review.fix.length > 0 ? ["fix 文件里写这些（证据见结果文件的 findings）：", ...review.fix.map((f) => `  [${f.severity}] ${f.at ? `${f.at} ` : ""}${f.summary}`)] : []),
    ...(review.unverified ? ["没验的验收点：", ...review.unverified.map((u) => `  ${unverifiedLabel(u.n, acceptance)}：${u.reason}`)] : []),
    ...(review.minor.length > 0 ? ["followups.md 抄这些（任务、文件:行、一句话、来自哪份结果文件）：", ...review.minor.map((f) => `  ${task}\t${f.at || "-"}\t${f.summary}\t${file}`)] : []),
  ].join("\n") + "\n");
}

/** orch 不敢自己判通过的（没验全、只做了类型检查、评审标错了、调研没有评审），由协调者确认，理由记进账本。 */
export function cmdAccept(args: Args): void {
  const [runName, task] = [need(args.pos[0], "run"), need(args.pos[1], "task")];
  const reason = need(args.opt.reason?.[0]?.trim(), "--reason <为什么可以算通过，或补验的证据>");
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const s = loadState(repo, runName);
  const seen = acceptable(repo, runName, task, readOnlyIn(cfg));
  if (seen.last && branchAt(cfg, s, task, seen.row, seen.last.head_sha) === "moved") {
    throw new Exit(1, `评审的是 ${seen.last.head_sha.slice(0, 12)}，${seen.row.branch} 上已经有新提交，那个结论作废。对最新的提交重新起评审；评审轮数已经用完的，把剩下的另立任务，这个 orch mark 成 abandoned`);
  }
  acceptTask(repo, runName, task, reason, readOnlyIn(cfg), seen);
  showStage(s, task, "done");
  process.stdout.write(`${task} 记成 verified，理由写进了 ledger.tsv\n`);
}

export function cmdMark(args: Args): void {
  const [runName, task, mark] = [need(args.pos[0], "run"), need(args.pos[1], "task"), need(args.pos[2], MARKS.join(" / "))];
  if (!MARKS.includes(mark as Mark)) throw new Exit(64, `只能记成 ${MARKS.join(" / ")}，现在是 ${mark}。verified 由 orch result 或 orch accept 记`);
  const repo = repoRoot();
  markTask(repo, runName, task, mark as Mark);
  const stage: Partial<Record<Mark, string>> = { failed: "failed", abandoned: "已放弃", fixing: "修复", ready: "重开" };
  const shown = stage[mark as Mark];
  if (shown) showStage(loadState(repo, runName), task, shown);
  const conflicts = mark === "fixing" ? fixingConflicts(repo, runName, loadConfig(repo), task) : [];
  process.stdout.write([`${task} 记成 ${mark}`, ...conflicts].join("\n") + "\n");
}
