import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import type { Args } from "./args";
import { resolveRole, type Config } from "./config";
import { HOME, fullShaAt, isReview, loadConfig, need, readOnlyIn, repoRoot } from "./context";
import { describeError, describeFailure, Exit } from "./errors";
import { fixLoopProblem } from "./fix-loop";
import { fixingConflicts } from "./gate";
import { unitRow, type Conclusion, type UnitRow } from "./ledger";
import { afterResearch, nextStep } from "./next-step";
import { MARKS, acceptTask, acceptable, changesCode, markTask, recordResult, type Mark, type Recorded } from "./record";
import { placeFor, runAt, type Place } from "./remote";
import { pickResult, resultName, writtenSince } from "./results";
import { otherCommit, reviewProblems } from "./review";
import { diffSnapshots, snapshotAt } from "./snapshot";
import { loadState, storeDir, updateState, withWorker, type RunState, type Snapshot, type Worker } from "./state";
import { judgeReview, needsOwnTask, resultProblem, type Finding, type Judgement, type Review } from "./verdict";
import { finalFixHint } from "./whole";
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
    // 又给它发了东西、摆着的还是读过的那份：先看新的是不是写在它自己那台了
    const hash = Bun.hash(text).toString(36);
    const stale = w?.owes !== undefined && !w.recorded?.blocked && (hash === w.recorded?.hash || hash === w.ignored) && !writtenSince(`${dir}/${found}`, w.owes);
    if (stale) {
      if (w.machine && writtenThere(placeFor(loadConfig(repo), repo, HOME, w.machine), `${dir}/${found}`, w.owes!)) throw new Exit("RESULT_ON_OTHER_MACHINE", `本机的 ${dir}/${found} 还是上次读过的那份。${strayHint(s, w, task, roleName)}`);
      process.stdout.write("注意：这还是上次读过的那份，它还没交新的\n");
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new Exit("RESULT_BAD_FORMAT", `结果文件不是合法 JSON：${dir}/${found}`); }
    // 先看格式：task 对得上、outcome 是规定的取值；评审类的角色（守则是 reviewer.md）结果里带 verdict 和 findings，也先看格式。
    // 格式不对的只让它改格式、不改动结论，所以这一层放在最前面
    const cfg = loadConfig(repo);
    const role = resolveRole(cfg, roleName);
    const problem = resultProblem(parsed, task);
    const review = !problem && isReview(role) ? judgeReview(parsed as Record<string, unknown>) : undefined;
    const bad = problem ?? (typeof review === "string" ? review : undefined);
    if (bad) {
      // 看过了：让它重写以后，orch wait 等的是改写后的
      if (s.tracked && w) updateState(repo, runName, (now) => withWorker(now, task, { ...(now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w), told: `result:${hash}` }));
      throw new Exit("RESULT_BAD_FORMAT", [`结果文件格式不对：${dir}/${found}`, bad, `让这个 worker 按守则里的结果文件格式重写，结论不变只改格式：${tell(s, w, task, roleName, `结果文件格式不对，见 ${dir}/${found}`)}`].join("\n"));
    }
    // 再看内容：按评审校验的角色（result = "review"）对照它起跑时附上的验收点逐条核对，不合格的不能拿来判结论，让它补全；评错了提交的才重评。
    // 升级前起的评审 worker 没附验收点（账本里没有这一项），它的结果内容不查，和升级前一样
    if (w?.acceptance && role.result === "review") {
      const place = placeFor(cfg, repo, HOME, w.machine);
      const want = { acceptance: w.acceptance, sha: w.sha, fullSha: (sha: string) => fullShaAt(place, sha) };
      const problems = reviewProblems(parsed, want);
      if (problems.length > 0) {
        throw new Exit(otherCommit(parsed, want) ? "REVIEW_WRONG_COMMIT" : "REVIEW_INCOMPLETE", [
          `评审结果不合格，不能拿它裁定（${found}）：`,
          ...problems.map((x) => `- ${x}`),
          ...(s.tracked && !otherCommit(parsed, want) ? [amend(repo, s, w, task, found, hash, problems), "它已经不在了，或者补过还是不合格，再重评："] : ["打回重评："]),
          // 结果没记上账，它还算在里面评审，不关掉就起不了新的
          ...(w.closed ? [] : [`  hc kill ${w.address}`]),
          `  orch spawn ${runName} ${task} ${roleName} --sha ${w.sha?.slice(0, 12) ?? "<提交>"} --task-brief <任务 brief> --brief <新的评审 brief>`,
        ].join("\n"));
      }
    }
    process.stdout.write(text.endsWith("\n") ? text : text + "\n");
    const read = { runName, task, roleName, w, found, text, parsed: parsed as Record<string, unknown>, review: typeof review === "string" ? undefined : review };
    // 和实现者共用目录的，第一次读时核对过就不再核对：之后实现者回来接着改，不是评审者动的
    const checked = w?.mode === "task" && w.recorded?.hash === hash && ![undefined, "tainted", "unchecked"].includes(w.recorded.conclusion);
    const touched = checked ? undefined : readonlyProblem(task, roleName, w);
    if (touched) {
      // 结论先不用，但要留一条：确认目录是别人动的以后，协调者靠它 orch accept
      const r = settle(repo, cfg, s, read, touched.conclusion);
      throw new Exit(touched.conclusion === "tainted" ? "READONLY_DIR_CHANGED" : "READONLY_DIR_UNREADABLE", r?.conclusion ? `${touched.message}\n确认是别人改的、评审也没有要修的，运行 orch accept ${runName} ${task} --reason "<谁改的>" 才算通过` : touched.message);
    }
    const recorded = settle(repo, cfg, s, read, undefined);
    if (review && typeof review !== "string") {
      printReview(review, runName, task, found, w?.acceptance ?? [], s.tracked ?? false, recorded?.conclusion);
      printRecorded(recorded, runName, task);
      // 要修的结论出来后，看它是不是在打转、是不是到了轮数上限；是就退出 6，让协调者换做法，不提示 orch fix
      const whole = finalFixHint(s, task);
      const loop = review.judgement === "fix" && !whole ? fixLoopProblem(cfg, s, task, roleName, review, dir) : undefined;
      if (loop) throw new Exit(loop.code, loop.message);
      if (recorded?.state === "fixing" && recorded.conclusion === "fix" && whole) process.stdout.write(`下一步：${whole}\n`);
      else if (recorded?.state === "fixing" && recorded.conclusion === "fix") {
        const conflicts = fixingConflicts(repo, runName, cfg, task);
        process.stdout.write([...conflicts.map(describeFailure), `下一步：${conflicts.length > 0 ? "等到了再" : ""}运行 orch fix ${runName} ${task}，它把上面要修的写成文件发给原来的实现者；要补充、或哪条不用修，写进一个文件用 --note 带上`].join("\n") + "\n");
      }
    } else {
      printRecorded(recorded, runName, task);
      const row = recorded ? unitRow(readFileSync(`${storeDir(repo, runName)}/units.tsv`, "utf8"), task) : undefined;
      const research = row !== undefined && !changesCode(s, row.role ?? "", task, readOnlyIn(cfg));
      const helper = row !== undefined && role.read_only && row.role !== roleName && (parsed as Record<string, unknown>).outcome === "succeeded";
      if (helper) process.stdout.write(`它是来帮忙的，${task} 的状态不因它改变。抽查出处以后，把结论贴进要用它的 brief，或用 orch fix、orch tell 的 --note 发过去\n`);
      else if (research && (parsed as Record<string, unknown>).outcome === "succeeded") process.stdout.write(`没有评审这一步。${afterResearch(cfg, s, task, row.role ?? "")}\n`);
      else {
        const next = nextStep(cfg, loadState(repo, runName), readFileSync(`${storeDir(repo, runName)}/units.tsv`, "utf8"), task);
        if (next) process.stdout.write(`下一步：${next}\n`);
      }
    }
    return;
  }
  const path = `${dir}/${w ? resultName(task, roleName, w.attempt) : `${task}-${roleName}-<轮次>.json`}`;
  const strayAt = w?.machine && runAt(placeFor(loadConfig(repo), repo, HOME, w.machine), ["test", "-f", path]).code === 0;
  const hint = strayAt
    ? strayHint(s, w, task, roleName)
    : "worker 还没写；hc read 看它的屏幕";
  throw new Exit(strayAt ? "RESULT_ON_OTHER_MACHINE" : "RESULT_MISSING", `结果文件不在本机：${path}\n${hint}`);
}

/** 少写了几栏的，让原来的评审者补上就行，不用从头再评一遍。缺什么写成文件，返回要跑的命令。 */
function amend(repo: string, s: RunState, w: Worker, task: string, found: string, hash: string, problems: readonly string[]): string {
  const file = `${storeDir(repo, s.run)}/results/${found.replace(/\.json$/, "-problems.md")}`;
  writeFileSync(file, [
    `你的评审结果 ${found} 不合格，下面几处补全以后重新写这个文件：`, "", ...problems.map((x) => `- ${x}`), "",
    "没验过的验收点要真去验，拿不出证据的发现就删掉，不要只补字样。已经核实过的结论不用改。",
  ].join("\n") + "\n");
  // 这一份看过了：orch wait 等的是补全以后的
  updateState(repo, s.run, (now) => withWorker(now, task, { ...(now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w), told: `result:${hash}` }));
  return `让它补全，不用重评：orch tell ${s.run} ${task} ${w.role} --note ${file}`;
}

/** 让它改一下再交的命令。旧账本不记谁欠结果，照旧直接 hc send。 */
const tell = (s: RunState, w: Worker | undefined, task: string, role: string, text: string): string =>
  (s.tracked && w ? `orch tell ${s.run} ${task} ${role} --text "${text}"` : `hc send ${w?.address ?? "<它的地址>"} "${task} 指令: ${text}"`);

/** 那台上有没有欠账之后写的同名文件。比的是「多久以前写的」，两台的时钟不一样也不要紧；GNU 和 macOS 的 stat 写法不同，都试。 */
function writtenThere(place: Place, path: string, owes: number): boolean {
  const r = runAt(place, ["sh", "-c", 'm=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1") && echo $(($(date +%s) - m))', "_", path]);
  // 两边都只到整秒，跨秒时会多算 1 秒，让出来
  return r.code === 0 && r.out !== "" && (Number(r.out) - 1) * 1000 <= Date.now() - owes;
}

const strayHint = (s: RunState, w: Worker, task: string, role: string): string =>
  `它写到了 ${w.machine} 本地的同名路径。让它补写：${tell(s, w, task, role, "结果文件要用 hc file write --on <协调者机器> 写回协调者机器，见 REPORT")}`;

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
    task: r.task, role: r.roleName, file: r.found, text: r.text, failed: r.parsed.outcome === "failed", blocked: r.parsed.outcome === "blocked",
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
    tainted: `评审者的目录被改过。是它改的，先把它改的撤掉（目录要回到被评的提交、没有没提交的改动），再重评；确认是别人改的，运行 orch accept ${runName} ${task} --reason "<谁改的>"`,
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
    return { conclusion: "unchecked", message: [`任务 ${task} 的 ${role} 是只读角色，但它的目录现在读不了，没法核对它改没改东西，这份结论先别用。`, `目录：${w.worktree}`, `原因：${describeError(e)}`].join("\n") };
  }
  const diff = diffSnapshots(w.snapshot, after);
  if (!diff) return undefined;
  // 共用目录里只是多了提交：结论本来就只对评的那个提交算数，由 conclusionFor 判成 stale，不另算一种
  if (w.mode === "task" && diff.headFrom !== diff.headTo && diff.appeared.length === 0 && diff.vanished.length === 0) {
    process.stdout.write(`注意：评审期间 ${w.worktree} 里有了新提交 ${diff.headTo.slice(0, 12)}。看一眼是谁提交的：评审者不该提交，是它的就先撤掉\n`);
    return undefined;
  }
  return { conclusion: "tainted", message: [
    `任务 ${task} 的 ${role} 是只读角色，但它的目录和起跑时不一样，这份结论先别用。`,
    `目录：${w.worktree}`,
    ...(diff.headFrom !== diff.headTo ? [`HEAD：${diff.headFrom} → ${diff.headTo}`] : []),
    ...(diff.appeared.length > 0 ? [`跑的过程中新出现：${diff.appeared.join("、")}`] : []),
    ...(diff.vanished.length > 0 ? [`起跑时有、现在没了：${diff.vanished.join("、")}`] : []),
    "对照这份清单：是它改的，评审结论作废，先把它改的撤掉再重评；改动落在仓库根目录的（调研直接跑在那里），拿去问用户，不要自己还原；是别人改的，结论照常用。",
  ].join("\n") };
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
  const own = review.minor.filter(needsOwnTask);
  const copy = review.minor.filter((f) => !needsOwnTask(f));
  const row = (f: Finding) => `  ${task}\t${f.at || "-"}\t${f.summary}\t${file}`;
  process.stdout.write([
    `--- orch 核对 ${file} ---`,
    `结论：${conclusion !== undefined && ["stale", "unchecked", "tainted"].includes(conclusion) ? `评审说${head[review.judgement]}，但先不算数` : head[review.judgement]}。${review.why}。${!tracked && ["pass", "confirm"].includes(review.judgement) ? `${review.judgement === "confirm" ? "没改行为的，" : ""}ledger.tsv 记结论，orch stage ${runName} ${task} done。` : ""}${!tracked && review.judgement === "fix" ? "把要修的（验证没过的，写 evidence 里的命令和输出）写成 fix 文件，用 hc send 发给原来的实现者，不夹 minor。" : ""}`,
    ...(count("blocker") + count("major") + count("minor") > 0 ? [`条数：blocker ${count("blocker")}、major ${count("major")}、minor ${count("minor")}`] : []),
    ...(review.fix.length > 0 ? ["要修的（证据见结果文件的 findings）：", ...review.fix.map((f) => `  [${f.severity}] ${f.at ? `${f.at} ` : ""}${f.summary}`)] : []),
    ...(review.unverified ? ["没验的验收点：", ...review.unverified.map((u) => `  ${unverifiedLabel(u.n, acceptance)}：${u.reason}`)] : []),
    ...(own.length > 0 ? [`要另派任务修，不留到收尾（这轮前面的任务带来的。先 git blame 看一眼，是别人合进主线的就当「原来就有」；是这轮的，把修复写成新任务加进 plan.toml，deps 写带来它的任务和 ${task}，再 orch plan ${runName}；design.md 也加一节，再 orch design ${runName}）：`, ...own.map(row)] : []),
    ...(copy.length > 0 ? ["followups.md 抄这些（任务、文件:行、一句话、来自哪份结果文件）：", ...copy.map(row)] : []),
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
    throw new Exit("REVIEW_STALE", `评审的是 ${seen.last.head_sha.slice(0, 12)}，${seen.row.branch} 上已经有新提交，那个结论作废。对最新的提交重新起评审；评审轮数已经用完的，把剩下的另立任务，这个 orch mark 成 abandoned`);
  }
  acceptTask(repo, runName, task, reason, readOnlyIn(cfg), seen);
  showStage(s, task, "done");
  process.stdout.write(`${task} 记成 verified，理由写进了 ledger.tsv\n`);
}

export function cmdMark(args: Args): void {
  const [runName, task, mark] = [need(args.pos[0], "run"), need(args.pos[1], "task"), need(args.pos[2], MARKS.join(" / "))];
  if (!MARKS.includes(mark as Mark)) throw new Exit("BAD_ARGS", `只能记成 ${MARKS.join(" / ")}，现在是 ${mark}。verified 由 orch result 或 orch accept 记`);
  const repo = repoRoot();
  markTask(repo, runName, task, mark as Mark);
  const stage: Partial<Record<Mark, string>> = { failed: "failed", abandoned: "已放弃", fixing: "修复", ready: "重开" };
  const shown = stage[mark as Mark];
  if (shown) showStage(loadState(repo, runName), task, shown);
  const conflicts = mark === "fixing" ? fixingConflicts(repo, runName, loadConfig(repo), task) : [];
  process.stdout.write([`${task} 记成 ${mark}`, ...conflicts.map(describeFailure)].join("\n") + "\n");
}
