import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Args } from "./args";
import { checkCommand } from "./checks";
import type { Config } from "./config";
import { isFile, isReview, loadConfig, loadPlan, need, repoRoot, unitsText } from "./context";
import { Exit } from "./errors";
import { fixLoopProblem } from "./fix-loop";
import { fixingConflicts } from "./gate";
import { unitRow } from "./ledger";
import { coordinatorAddress as replyAddress } from "./machine";
import { resultName } from "./results";
import { checkAlive, sendText, standingPart, viaOf, whereIs, writeNumbered } from "./send";
import { mustNotDisturb } from "./shared-dir";
import { currentWorkers, latestOf, loadState, owing, storeDir, updateState, withDecision, withWorker, type RunState, type Worker } from "./state";
import { judgeReview, type Review } from "./verdict";
import { finalFixHint } from "./whole";

// 发修复：把评审要修的条目写成文件，发给原来的实现者。发之前过一遍闸门：名额和文件、打没打转、它修过几轮。

/** 同一个 worker 最多修几轮，再修就换人：上下文越长越修不动。 */
const MAX_FIXES_PER_WORKER = 2;

interface Source {
  readonly role: string;
  readonly file: string;
  readonly sha: string;
  /** 评审者地址:结果的指纹。发过的不再发 */
  readonly key: string;
  readonly review: Review;
  readonly raw: Record<string, unknown>;
}

/** 每种评审最近一份结论，挑出要修的。协调者用 orch accept 驳回过的不算。 */
function sourcesOf(cfg: Config, s: RunState, task: string, dir: string): readonly Source[] {
  const reviewers = latestOf(currentWorkers(s.tasks[task]).filter((w) => cfg.roles[w.role] !== undefined && isReview(cfg.roles[w.role]!)));
  return reviewers.filter((w) => w.recorded?.conclusion === "fix" && !w.recorded.waived).map((w) => {
    const file = resultName(task, w.role, w.attempt);
    const path = `${dir}/results/${file}`;
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    // 记账以后又改过的，要先读过、判过，才能照着发
    if (Bun.hash(text).toString(36) !== w.recorded?.hash) throw new Exit("RESULT_CHANGED", `评审结果 ${path} 和记账时不一样了，先运行 orch result ${s.run} ${task} ${w.role}`);
    const raw = JSON.parse(text) as Record<string, unknown>;
    const review = judgeReview(raw);
    if (typeof review === "string") throw new Exit("RESULT_BAD_FORMAT", `评审结果格式不对：${path}\n${review}`);
    return { role: w.role, file, sha: w.sha ?? String(raw.head_sha ?? ""), key: `${w.address}:${w.recorded.hash}`, review, raw };
  });
}

/** 它现在摆着的结果的指纹。 */
function resultHash(dir: string, task: string, w: Worker): string | undefined {
  const path = `${dir}/results/${resultName(task, w.role, w.attempt)}`;
  return existsSync(path) ? Bun.hash(readFileSync(path, "utf8")).toString(36) : undefined;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const objects = (v: unknown): readonly Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
const indent = (s: string): string => s.split("\n").join("\n   ");

/** 一份评审要修的条目。证据原样带上，实现者不用去翻结果文件。 */
function itemsOf(src: Source): readonly string[] {
  const raw = objects(src.raw.findings).filter((f) => f.severity !== "minor");
  const items = src.review.fix.map((f, i) => {
    const evidence = text(raw[i]?.evidence);
    return `[${f.severity}] ${f.at ? `${f.at} ` : ""}${f.summary}${evidence ? `\n   证据：${indent(evidence)}` : ""}`;
  });
  const ran = src.raw.verdict === "verifier-failed" ? objects(src.raw.evidence).map((e) => `- ${text(e.cmd)}\n  ${text(e.result)}`) : [];
  // 哪条命令没过，结果文件里没有单独标，所以全列出来，不替评审者猜
  return ran.length > 0 ? [...items, `评审说验证没过。它跑过的命令和输出如下，没过的要修到通过：\n   ${indent(ran.join("\n"))}`] : items;
}

function fixText(task: string, dir: string, w: Worker, sources: readonly Source[], note: string, verify: string, check: string | undefined, reply: string): string {
  const items = sources.flatMap(itemsOf);
  return [
    `# ${task} 修复`,
    ...(sources.length > 0 ? [sources.map((x) => `${x.role} 评的是提交 ${x.sha}，结果文件 ${dir}/results/${x.file}`).join("\n")] : []),
    ...(items.length > 0 ? [`## 要修的\n\n${items.map((x, i) => `${i + 1}. ${x}`).join("\n")}`] : []),
    ...(note ? [`## 协调者补充（和上面不一致的，以这里为准）\n\n${note}`] : []),
    `## 怎么验\n\n${verify ? `${verify}\n\n` : ""}${check ? `改动全部提交以后，${w.mode === "none" ? "在你自己建的 worktree 里" : ""}用这条命令跑它：\n${check}\n\n` : ""}每一条都要有跑过的命令和输出，写进结果文件的 evidence。`,
    `## 做完\n\n只改上面这些，提交在当前分支，不 push。先更新你的结果文件（你的 REPORT 段写的那个；${w.address} 的是 ${dir}/results/${resultName(task, w.role, w.attempt)}，换了人接手的不要写到它里面），${w.quiet ? "写好就停下，成功了不用发消息" : `再运行 hc send ${reply} "${task} done: <一句话结论>"`}。`,
    standingPart(dir),
  ].join("\n\n") + "\n";
}

export function cmdFix(args: Args): void {
  const [runName, task] = [need(args.pos[0], "run"), need(args.pos[1], "task")];
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const s = loadState(repo, runName);
  if (!s.tracked) throw new Exit("OLD_LEDGER", `编排 ${runName} 的账本是升级前建的，照旧手工发：把要修的写成 briefs/${task}-fix<n>.md，再 hc send <实现者地址> "${task} 修复: <一句话>。见 <文件的绝对路径>"`);
  const whole = finalFixHint(s, task);
  if (whole) throw new Exit("FINAL_NEEDS_FIX_TASK", `整体验证没有自己的实现者，不能 orch fix。${whole}`);
  const dir = storeDir(repo, runName);
  const row = unitRow(unitsText(repo, runName), task);
  if (row?.state !== "fixing") throw new Exit(row ? "WRONG_STATE" : "NO_TASK", row ? `任务 ${task} 现在是 ${row.state}，不是 fixing。评审回来了先运行 orch result；验过的又要改，先运行 orch mark ${runName} ${task} fixing` : `units.tsv 里没有任务 ${task}`);
  const w = s.tasks[task]?.workers.find((x) => x.address === row.terminal);
  if (!w) throw new Exit("NO_WORKER", `run.json 里找不到 ${task} 的实现者 ${row.terminal}`);

  const notePath = args.opt.note?.[0] === undefined ? undefined : resolve(args.opt.note[0]);
  if (notePath !== undefined && !isFile(notePath)) throw new Exit("FILE_NOT_FOUND", `--note 的文件不存在：${notePath}`);
  const note = notePath === undefined ? "" : readFileSync(notePath, "utf8").trim();
  const again = args.bool.has("again");
  const fixes = w.fixes ?? [];
  // --again：上一份没确认送达、实际没收到，重发它
  const before = again ? fixes.slice(0, -1) : fixes;
  const all = sourcesOf(cfg, s, task, dir);
  const others = (s.tasks[task]?.workers ?? []).filter((x) => x.address !== w.address).flatMap((x) => x.fixes ?? []);
  const done = new Set([...others, ...before].flatMap((f) => f.of));
  const sources = all.filter((x) => !done.has(x.key));
  const items = sources.flatMap(itemsOf);
  const resend = `已经发过了，不重发。等 ${w.address} 交结果；hc read 确认它没收到的，带 --again 重发`;
  if (items.length === 0 && !note) {
    if (all.length > 0 && sources.length === 0) throw new Exit("ALREADY_SENT", `这份评审要修的${resend}；要补充，写成文件用 --note 带上`);
    throw new Exit("NOTHING_TO_FIX", `评审没有列出要修的，不知道让它修什么：把要修的写成文件，用 --note <文件> 带上`);
  }

  // 没有新的要修，补充说明也发过：就是同一条命令又跑了一遍
  const noteHash = note ? Bun.hash(note).toString(36) : undefined;
  if (items.length === 0 && before.some((f) => f.note === noteHash)) throw new Exit("ALREADY_SENT", `这份补充说明${resend}`);

  const conflicts = fixingConflicts(repo, runName, cfg, task, args.bool.has("allow-overlap"));
  if (conflicts.length > 0) throw new Exit(conflicts[0]!.code, conflicts.map((x) => x.message).join("\n"));

  const plan = s.planned ? loadPlan(repo, runName) : undefined;
  const via = viaOf(cfg, w);
  const verify = plan?.tasks.find((t) => t.id === task)?.verify ?? "";
  const file = writeNumbered(dir, task, "fix", fixText(task, dir, w, sources, note, verify, checkCommand(s, task, w, verify), replyAddress(s.coordinator, via)));
  const name = file.slice(dir.length + 1);
  // 发不发得出去都记：换人接手的照这份清单做，评审者也要知道
  if (note) updateState(repo, runName, (now) => withDecision(now, task, { file }));
  const loop = sources.map((x) => fixLoopProblem(cfg, s, task, x.role, x.review, `${dir}/results`)).find(Boolean);
  if (loop) throw new Exit(loop.code, `${loop.message}\n要修的清单写在 ${file}，没有发`);
  const rounds = before.filter((f) => f.of.length > 0).length;
  if (rounds >= MAX_FIXES_PER_WORKER) {
    throw new Exit("FIX_LIMIT", `${w.address} 已经修过 ${rounds} 轮，不再发给它，换人。清单写在 ${file}：写一份新 brief 引用它，带上原 worker 试过什么，再运行 orch spawn ${runName} ${task} ${w.role} --brief <新 brief>`);
  }
  checkAlive(w, "orch fix", `清单写在 ${file}。写一份新 brief 引用它，起一个新的：orch spawn ${runName} ${task} ${w.role} --brief <新 brief>`);

  // 发修复之前交的，等的不是它。发之前取：发的那一会儿里它可能正好交新的
  const old = resultHash(dir, task, w);
  const sent = sendText(w.address, `${task} 修复: ${items.length > 0 ? `${items.length} 条要修` : "协调者有补充"}。见 ${whereIs(file, via)}`);
  if (sent.state === "refused") throw new Exit("NOT_SENT", `没有发出去：${sent.detail}`);
  // 没确认送达的也记下：它可能收到了，再跑一次 orch fix 不能又发一遍
  updateState(repo, runName, (now) => {
    const latest = now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w;
    return withWorker(now, task, { ...owing(latest), ...(old ? { ignored: old } : {}), fixes: [...before, { file: name, of: sources.map((x) => x.key), ...(noteHash ? { note: noteHash } : {}) }] });
  });
  if (sent.state === "unsure") throw new Exit("SEND_UNCONFIRMED", `hc send 没有确认送达：${sent.detail}；先 hc read ${w.address} 看它收到没有。确认没收到，才运行 orch fix ${runName} ${task} --again（原来带的 --note 照带）`);
  process.stdout.write(`已发给 ${w.address}（${w.role}）：${file}\n`);
}

/** 给在跑的 worker 发答复、指令：一行话，或一个文件。发了它就又欠一份结果，orch wait 才知道要等它。 */
export function cmdTell(args: Args): void {
  const [runName, task, role] = [need(args.pos[0], "run"), need(args.pos[1], "task"), need(args.pos[2], "role")];
  const line = args.opt.text?.[0]?.trim() ?? "";
  const notePath = args.opt.note?.[0] === undefined ? undefined : resolve(args.opt.note[0]);
  if (!line && notePath === undefined) throw new Exit("BAD_ARGS", "缺少内容：--text <一行话>，或 --note <文件>");
  if (/[\r\n]/.test(line)) throw new Exit("BAD_ARGS", "--text 只能写一行；长的写成文件，用 --note <文件>");
  if (notePath !== undefined && !isFile(notePath)) throw new Exit("FILE_NOT_FOUND", `--note 的文件不存在：${notePath}`);
  const repo = repoRoot();
  const cfg = loadConfig(repo);
  const s = loadState(repo, runName);
  if (!s.tracked) throw new Exit("OLD_LEDGER", `编排 ${runName} 的账本是升级前建的，照旧手工发：hc send <它的地址> "${task} 指令: <一句话>。见 <文件的绝对路径>"`);
  const dir = storeDir(repo, runName);
  const w = s.tasks[task]?.workers.findLast((x) => x.role === role);
  if (!w) throw new Exit("NO_WORKER", `任务 ${task} 没有 ${role} worker`);
  // 没确认送达的可能收到了，能跟它说话；说通了就证明它在，不用再补发任务
  if (!w.delivered && !w.unsure) throw new Exit("NOT_DELIVERED", `${w.address} 的任务还没送达，先 orch deliver ${runName} ${task} ${role}`);
  checkAlive(w, "orch tell", w.closed ? `它的活干完了，orch 已经把它关了。还有要做的，写一份 brief 起一个新的，接着用原来的分支和目录：orch spawn ${runName} ${task} ${role} --brief <新 brief>` : "按 failure.md 处理");

  if (!(cfg.roles[role]?.read_only ?? false)) mustNotDisturb(s, task, w.worktree, w.machine);

  const file = notePath === undefined ? undefined : writeNumbered(dir, task, "note", `${readFileSync(notePath, "utf8").trim()}\n\n${standingPart(dir)}\n`);
  const body = [line, file ? `见 ${whereIs(file, viaOf(cfg, w))}` : ""].filter(Boolean).join("。");
  // 格式不对、让它重写的那份已经看过了，等的是改写以后的。没看过的照常提醒去读
  const old = resultHash(dir, task, w);
  const seen = old !== undefined && w.told === `result:${old}` ? old : undefined;
  const sent = sendText(w.address, `${task} ${w.recorded?.blocked ? "答复" : "指令"}: ${body}`);
  if (sent.state === "refused") throw new Exit("NOT_SENT", `没有发出去：${sent.detail}`);
  // 答复提问、给改代码的人的指令，后来的评审者也要知道；让只读的重写结果这类不用
  const decides = w.recorded?.blocked === true || !(cfg.roles[role]?.read_only ?? false);
  updateState(repo, runName, (now) => {
    const latest = now.tasks[task]?.workers.find((x) => x.address === w.address) ?? w;
    const next = withWorker(now, task, { ...owing(latest), ...(sent.state === "sent" ? { delivered: true, unsure: undefined } : {}), ...(seen ? { ignored: seen } : {}) });
    return decides ? withDecision(next, task, file ? { file } : { text: line }) : next;
  });
  if (sent.state === "unsure") throw new Exit("SEND_UNCONFIRMED", `hc send 没有确认送达：${sent.detail}；先 hc read ${w.address} 看它收到没有，没收到再发`);
  process.stdout.write(`已发给 ${w.address}（${role}）${file ? `：${file}` : ""}\n`);
}
