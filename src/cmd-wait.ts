import { existsSync, readFileSync } from "node:fs";
import type { Args } from "./args";
import { reviewJob, startReview } from "./auto-review";
import { runningCheck } from "./checks";
import { closeFinished } from "./close";
import { loadConfig, need, repoRoot, unitsText } from "./context";
import { describeError, Exit } from "./errors";
import { unitRow } from "./ledger";
import { readiness, type TerminalInfo } from "./ready";
import { resultName, writtenSince } from "./results";
import { currentWorkers, latestOf, loadState, storeDir, updateState, withWorker, type RunState, type Worker } from "./state";
import { run } from "./sys";

// 等 worker：有事要处理才返回，说清是谁、什么情况、下一步做什么。不用管的动静（评审期间实现者闲着、一轮结束但结果早读过）自己接着等。

/** Bash 工具一次最多跑 600 秒，留出查状态的时间。 */
const DEFAULT_SECONDS = 580;
/** orch check 跑没跑完 hc 不会报，隔这么久自己看一眼。 */
const CHECK_AGAIN_MS = 5000;
/** hc 漏报一次也不至于一直等下去：最多隔这么久自己看一遍。 */
const LAP_SECONDS = 60;
/** 刚起、刚发的，hc 的状态可能还没跟上；还没送达的，可能另一个 orch spawn 正在等它就绪。 */
const SETTLE_MS = { sent: 15_000, unsent: 120_000 };
/** 起一个评审最多要一分半，还要留出发任务的时间；这一次等得太久了就不起，下一次 orch wait 再起，免得做到一半被 Bash 工具的时限打断。 */
const LAST_START_MS = 420_000;
const CLOSED = ["verified", "landed", "failed", "abandoned"];
/** 接下来可能要起评审的：评过、验过的，也可能又让它改了 */
const CHANGING = ["running", "fixing", "review", "verified"];
/** 不是在等谁交结果，是在等 orch check 跑完的那几条，记号这样开头 */
const CHECK = "check:";

/** news 要处理；asking 停下来问了、在等答复；busy 在干活 */
interface Seen {
  readonly kind: "news" | "asking" | "busy";
  readonly task: string;
  readonly worker: Worker;
  readonly line: string;
  /** 同一件事的记号：为它叫醒过一次，就不再为它返回 */
  readonly key: string;
  /** 刚发过，hc 的状态还不能信：过这么多毫秒再看 */
  readonly recheck?: number;
}

type Info = TerminalInfo & { readonly turn?: number; readonly status_ms?: number | null; readonly exit_code?: number | null };

/** 新交的、还没用 orch result 读过的结果。正在写的（读出来不是完整的 JSON）等它写完。 */
function unread(dir: string, task: string, w: Worker, writing: boolean): string | undefined {
  const path = `${dir}/results/${resultName(task, w.role, w.attempt)}`;
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8");
  const hash = Bun.hash(text).toString(36);
  // 读过的不算；除非又欠了一份、它后来重新交的（内容可以一样）。停下来问的那份读过就是读过了
  const again = w.owes !== undefined && !w.recorded?.blocked && writtenSince(path, w.owes);
  if ((hash === w.recorded?.hash || hash === w.ignored) && !again) return undefined;
  if (writing) {
    try { JSON.parse(text); } catch { return undefined; }
  }
  return hash;
}

function look(run_: string, dir: string, task: string, w: Worker): readonly Seen[] {
  const got = run(["hc", "get", "--json", w.address]);
  const info: Info | undefined = got.code === 0 ? (JSON.parse(got.out) as Info) : undefined;
  const state = info ? readiness(info) : got.code === 3 ? "exited" : "unknown";
  const who = `${task} 的 ${w.role}（${w.address}）`;
  const seen = (kind: Seen["kind"], line: string, key = ""): Seen => ({ kind, task, worker: w, line, key });
  // 同一轮里弹第二个对话框也是新情况：连状态是什么时候变的一起记
  const at = `${info?.turn ?? "-"}:${info?.status_ms ?? "-"}`;

  const fresh = unread(dir, task, w, state === "booting");
  const age = Date.now() - (w.owes ?? 0);
  const rest = w.owes === undefined ? 0 : (w.delivered ? SETTLE_MS.sent : SETTLE_MS.unsent) - age;
  // 任务没发出去又停在对话框上的，orch spawn 不会再等它，现在就要处理
  const settling = rest > 0 && state !== "exited" && (w.delivered || state !== "blocked");
  const busy = seen("busy", `${who}${w.owes ? ` ${Math.round(age / 60_000)} 分钟` : ""}`);
  // 交了的先读，别的读完再说；它可能还没收工，那就还算在干活
  if (fresh) return [seen("news", `${who} 交了结果：orch result ${run_} ${task} ${w.role}`, `result:${fresh}`), ...(state === "booting" ? [busy] : [])];
  // 一直不报状态、任务又没发出去的，不是在干活；orch spawn 可能还在等它就绪，过了那段再说
  if (state === "booting" && (w.delivered || w.unsure || rest > 0)) return [w.delivered || w.unsure ? busy : { ...busy, recheck: rest }];
  if (settling) return [{ ...busy, recheck: rest }];
  // 不欠结果的，闲着、退出了都不用管；要用它的时候（orch fix）再查
  if (w.owes === undefined) return [];

  if (state === "unknown") return [seen("news", `${who} 查不到状态，不要当它退出了，见 failure.md：${(got.err || got.out).slice(0, 200)}`, "unknown")];
  if (state === "exited") return [seen("news", `${who} 退出了，没交结果${info?.exit_code == null ? "" : `（exit ${info.exit_code}）`}：按 failure.md 的重试表处理`, "exited")];
  if (state === "error") return [seen("news", `${who} 出错了：hc read ${w.address} 看原因，按 failure.md 处理`, `error:${at}`)];
  if (!w.delivered) {
    const fix = `运行 orch deliver ${run_} ${task} ${w.role}`;
    return [seen("news", w.unsure
      ? `${who} 的任务发过，但没确认送达：hc read ${w.address} 看它收到没有，确认没收到才${fix}`
      : `${who} 起来了，任务还没发${state === "blocked" ? "，卡在对话框上" : state === "booting" ? "，它也一直没报状态" : ""}：hc read ${w.address}，处理后${fix}`, `undelivered:${state}:${at}`)];
  }
  if (state === "blocked") return [seen("news", `${who} 停在对话框或提问上：hc read ${w.address}`, `blocked:${at}`)];
  if (w.recorded?.blocked) return [seen("asking", who)];
  return [seen("news", `${who} 停下来了，但没交结果：hc read ${w.address}${w.machine ? `；也可能写在 ${w.machine} 上了，orch result ${run_} ${task} ${w.role} 会核对` : ""}`, `idle:${at}`)];
}

/** 每个角色最近起的那个。已经有结局的任务，只看还欠着结果的（比如 verified 以后又让它 rebase）。 */
function scan(s: RunState, units: string, dir: string): readonly Seen[] {
  return Object.entries(s.tasks)
    .flatMap(([id, t]) => latestOf(currentWorkers(t)).filter((w) => !w.closed).filter((w) => w.owes !== undefined || !CLOSED.includes(unitRow(units, id)?.state ?? "")).flatMap((w) => look(s.run, dir, id, w)));
}

/** 实现者说做完了、没有要问的，它报的是哪个提交；报失败、停下来问、还没写好的是空的。 */
function doneAt(path: string): string | undefined {
  try {
    const r = JSON.parse(readFileSync(path, "utf8")) as { outcome?: unknown; head_sha?: unknown; questions?: unknown } | null;
    return r?.outcome === "succeeded" && !(Array.isArray(r.questions) && r.questions.length > 0) && typeof r.head_sha === "string" ? r.head_sha.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 实现者的 orch check 还在目录里跑（运行它的命令超时被杀了）：这个任务算还在干，跑完再往下走。
 * 现在起评审，两边会互相干扰。交了结果的先压着不报；报失败、停下来问的照常报，那些要马上处理。
 */
function withChecks(repo: string, runName: string, units: string, dir: string, seen: readonly Seen[]): readonly Seen[] {
  return Object.entries(loadState(repo, runName).tasks).reduce((all: readonly Seen[], [task, t]) => {
    const row = unitRow(units, task);
    const w = t.workers.find((x) => x.address === row?.terminal);
    if (!t.checking || !w || !CHANGING.includes(row?.state ?? "")) return all;
    const mine = all.filter((x) => x.worker.address === w.address);
    // 报过的不再压：照样列着，接着等就是
    const result = mine.find((x) => x.key.startsWith("result:") && w.told !== x.key);
    if (result) {
      // 换了目录的，原来那个目录里的不碍事；报的不是它在跑的提交，也不用等
      const sha = doneAt(`${dir}/results/${resultName(task, w.role, w.attempt)}`);
      if (!sha || !t.checking.sha.startsWith(sha)) return all;
    } else if (w.mode !== "branch" || mine.some((x) => x.kind !== "news") || w.recorded?.blocked || w.recorded?.failed) return all; // 还在干活的它自己会等；评审不进它目录的不用等
    const check = runningCheck(repo, runName, task);
    if (!check) return all;
    const line = `${task} 的 orch check（${result ? "实现者交了结果，在等它跑完，" : ""}输出在 ${check.log}）`;
    // told 不带：那是为别的事叫醒过的记号，不能因为这里在等就清掉
    return [...all.filter((x) => x !== result), { kind: "busy", task, worker: { ...w, told: undefined }, line, key: result ? "" : `${CHECK}${check.log}`, recheck: CHECK_AGAIN_MS }];
  }, seen);
}

interface HcWait { readonly reason?: string }

function hcWait(seconds: number): string {
  const r = run(["hc", "wait", "--children", "any", "--json", "--timeout", String(seconds)]);
  try {
    return (JSON.parse(r.out) as HcWait).reason ?? "";
  } catch {
    throw new Exit("COMMAND_FAILED", `hc wait 出错（${r.code}）：${r.err || r.out}`);
  }
}

function tellAll(repo: string, runName: string, xs: readonly Seen[], key: (x: Seen) => string | undefined): void {
  updateState(repo, runName, (now) => xs.reduce((acc, x) => {
    const w = acc.tasks[x.task]?.workers.find((y) => y.address === x.worker.address);
    if (!w) return acc;
    const { told: _, ...rest } = w;
    const told = key(x);
    return withWorker(acc, x.task, { ...rest, ...(told ? { told } : {}) });
  }, now));
}

/**
 * 说过了、还停着、但可能自己接着干的：用量到顶在等恢复，或者用户直接在它窗口里处理了。
 * 第二次等到它就别马上返回：成功了不发消息，没人在等就没人知道它做完了。退出了的、任务没发出去的不会自己好。
 */
const mayResume = (x: Seen): boolean => x.kind === "news" && x.worker.told === x.key && /^(idle|error|blocked|unknown)/.test(x.key);

interface Handled {
  /** 已经自动做了的 */
  readonly done: readonly string[];
  /** 没自动做的，为什么。按 Seen 的记号找 */
  readonly why: ReadonlyMap<string, string>;
  /** 这一次来不及做，留给下一次 orch wait 的 */
  readonly later: ReadonlySet<string>;
}

const idOf = (x: Seen): string => `${x.worker.address} ${x.key}`;

/** 新交的结果里，下一步固定是起评审的直接起。每份只试一次，起不成就交给协调者。 */
function advance(repo: string, runName: string, fresh: readonly Seen[], began: number, sofar: Handled): Handled {
  return fresh.filter((x) => x.key.startsWith("result:") && !sofar.why.has(idOf(x)) && !sofar.later.has(idOf(x))).reduce((h: Handled, x): Handled => {
    const because = (why: string): Handled => ({ ...h, why: new Map([...h.why, [idOf(x), why]]) });
    try {
      // 每次都重新读：上一个刚起来，账本已经变了
      const s = loadState(repo, runName);
      const job = reviewJob(loadConfig(repo), s, unitsText(repo, runName), x.task, x.worker);
      if (job === undefined || typeof job === "string") return because(job ?? "");
      if (Date.now() - began > LAST_START_MS) return { ...h, later: new Set([...h.later, idOf(x)]) };
      const r = startReview(s, job);
      return r.started ? { ...h, done: [...h.done, r.line] } : because(r.line);
    } catch (e) {
      return because(describeError(e));
    }
  }, sofar);
}

export function cmdWait(args: Args): void {
  const runName = need(args.pos[0], "run");
  const seconds = Number(args.opt.timeout?.[0] ?? DEFAULT_SECONDS);
  if (!Number.isInteger(seconds) || seconds < 1) throw new Exit("BAD_ARGS", `--timeout 要写秒数，现在是 ${args.opt.timeout?.[0]}`);
  const repo = repoRoot();
  const dir = storeDir(repo, runName);
  if (!loadState(repo, runName).tracked) throw new Exit("OLD_LEDGER", `编排 ${runName} 的账本是升级前建的，orch 没记谁欠结果。照旧运行 hc wait --children any --timeout 590`);
  const start = Date.now();
  const deadline = start + seconds * 1000;
  const survey = () => {
    const units = unitsText(repo, runName);
    return withChecks(repo, runName, units, dir, scan(loadState(repo, runName), units, dir));
  };
  const freshOf = (xs: readonly Seen[]) => xs.filter((x) => x.kind === "news" && x.worker.told !== x.key);
  let handled: Handled = { done: [], why: new Map(), later: new Set() };
  let checking: readonly Seen[] = [];
  let ended: readonly Seen[] = [];
  for (let why = ""; ; ) {
    const seen = survey();
    // 等着的 orch check 了结了：没有新结果会替它叫醒协调者，要单独说一声
    const tasks = loadState(repo, runName).tasks;
    ended = [...ended, ...checking.filter((x) => tasks[x.task]?.checking === undefined)];
    checking = seen.filter((x) => x.key.startsWith(CHECK));
    const before = handled.done.length;
    handled = advance(repo, runName, freshOf(seen), start, handled);
    const started = handled.done.slice(before);
    // 马上打出来：后面等的时候出错了，这几句也不会丢
    if (started.length > 0) process.stdout.write(`已经自动起了评审：\n${started.map((x) => `  ${x}\n`).join("")}`);
    // 起了评审，账本就变了；起的那会儿里可能又有人交了：从头再来一遍，新交的也照样处理
    if (started.length > 0) continue;
    const fresh = freshOf(seen);
    const left = Math.ceil((deadline - Date.now()) / 1000);
    const busy = seen.some((x) => x.kind === "busy");
    // 又在干活了：之前说的那件事过去了，再出就是新的一次
    const over = seen.filter((x) => x.kind === "busy" && x.worker.told !== undefined && !x.worker.told.startsWith("result:"));
    if (over.length > 0) tellAll(repo, runName, over, () => undefined);
    if (fresh.length > 0 || ended.length > 0 || why === "message" || left <= 0 || !(busy || seen.some(mayResume))) {
      if (fresh.length > 0) tellAll(repo, runName, fresh.filter((x) => !handled.later.has(idOf(x))), (x) => x.key);
      process.stdout.write(report(seen, fresh, why === "message", busy, handled, ended));
      return;
    }
    // 上次看还在收尾的，这会儿多半停下了
    closeFinished(repo, runName);
    const began = Date.now();
    const soon = seen.flatMap((x) => (x.recheck === undefined ? [] : [Math.ceil(x.recheck / 1000)]));
    why = hcWait(Math.min(left, LAP_SECONDS, ...soon));
    // hc 马上就返回的，歇一下再看，不空转
    if (why !== "message" && Date.now() - began < 1000) Bun.sleepSync(1000);
  }
}

function report(seen: readonly Seen[], fresh: readonly Seen[], message: boolean, busy: boolean, handled: Handled, ended: readonly Seen[]): string {
  const told = (x: Seen): string => {
    if (handled.later.has(idOf(x))) return `${x.task} 的 ${x.worker.role}（${x.worker.address}）做完了，这次来不及起评审：再运行一次 orch wait，它会接着起`;
    const why = handled.why.get(idOf(x));
    return why ? `${x.line}（没有自动起评审：${why}）` : x.line;
  };
  const part = (title: string, xs: readonly Seen[]) => (xs.length > 0 ? [`${title}：`, ...xs.map((x) => `  ${told(x)}`)] : []);
  const inline = (title: string, xs: readonly Seen[]) => (xs.length > 0 ? [`${title}：${xs.map((x) => x.line).join("、")}`] : []);
  return [
    ...part("要处理", fresh),
    ...ended.map((x) => `${x.task} 的 orch check 已经结束（输出在 ${x.key.slice(CHECK.length)}）：在等它才能起的评审，现在可以起了`),
    ...(message ? ["有发给你的消息：结束这次调用就会收到"] : []),
    ...part("之前说过、还没处理", seen.filter((x) => x.kind === "news" && !fresh.includes(x))),
    ...inline("等你答复", seen.filter((x) => x.kind === "asking")),
    ...inline("还在干", seen.filter((x) => x.kind === "busy")),
    ...(!busy && seen.some(mayResume) ? ["停着的如果是在等用量恢复，就再运行一次 orch wait 接着等；不是的，现在处理"] : []),
    ...(!busy ? ["没有在干活的 worker：处理完上面的，再用 orch ready 看哪些等你动手、能起哪些"] : fresh.length === 0 && ended.length === 0 && !message ? ["到点了，没有新情况。比 brief 的 TIMEBOX 久的，hc read 看一眼；没事就再等"] : []),
  ].join("\n") + "\n";
}
