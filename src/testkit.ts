import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// 端到端测试的台子：在临时仓库里真的运行 bin/orch，只把 hc 和 herdr-app 换成假的（记下收到的命令，不碰真实的终端和窗口）。

export const ORCH = resolve(import.meta.dir, "../bin/orch");

// 起得来、马上就绪、收得到消息；每次 run 给一个新地址
const LIVE_HC = (log: string) => `echo "$*" >> '${log}'
case "$1" in
  run) echo "{\\"address\\":\\"t9$(grep -c '^run' '${log}')\\"}" ;;
  get) echo '{"state":"live","status":{"state":"idle"}}' ;;
  send) echo '{"started":true}' ;;
esac`;
const HERDR = (log: string) => `echo "$*" >> '${log}'
[ "$1" = ls ] && echo '{"spaces":[{"id":"sp1","tabs":[{"id":"tb1","name":"x","terminals":[{"terminal":"t1","pane":"p1"}]}]}]}'
exit 0`;

export interface Ran { readonly code: number | null; readonly out: string; readonly err: string }

export function makeRig() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orch-e2e-")));
  const repo = `${root}/repo`;
  const hcLog = `${root}/hc.log`;
  const herdrLog = `${root}/herdr.log`;
  const { ORCH_WORKER: _, ...outer } = process.env;
  const env = {
    ...outer, PATH: `${root}/bin:${process.env.PATH}`, HC_TERMINAL_ID: "t1",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const sh = (cmd: string[], cwd = repo): Ran => {
    const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", env });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const stub = (name: string, body: string) => {
    writeFileSync(`${root}/bin/${name}`, `#!/bin/sh\n${body}\n`);
    chmodSync(`${root}/bin/${name}`, 0o755);
  };
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const table = (name: string) => {
    const [head = "", ...rows] = read(`${repo}/.orch/r/${name}`).split("\n").filter(Boolean);
    const cols = head.split("\t");
    return rows.map((r) => Object.fromEntries(r.split("\t").map((v, i) => [cols[i] ?? i, v])) as Record<string, string>);
  };

  mkdirSync(`${root}/bin`);
  mkdirSync(repo);
  stub("hc", LIVE_HC(hcLog));
  stub("herdr-app", HERDR(herdrLog));
  sh(["git", "init", "-q", "-b", "main"]);
  sh(["git", "commit", "-q", "--allow-empty", "-m", "init"]);
  put(".orch.toml", "[implementer]\nskills = []\n[reviewer]\nskills = []\n[explorer]\nskills = []\n[architect]\nskills = []\n");

  const orch = (...args: string[]) => sh([ORCH, ...args]);
  /** 运行 orch plan。技术方案不是这条测试要看的：过了就给每个会改代码的任务写「不用方案」，定下来。返回 orch plan 的输出 */
  const plan = (run = "r"): Ran => {
    const planned = orch("plan", run);
    if (planned.code !== 0) return planned;
    const { tasks } = Bun.TOML.parse(read(`${repo}/.orch/${run}/plan.toml`)) as { tasks: { id: string }[] };
    put(`.orch/${run}/design.md`, `## 各任务\n${tasks.map((t) => `### ${t.id}\n不用方案：测试\n`).join("")}`);
    const settled = orch("design", run);
    if (settled.code !== 0) throw new Error(settled.err);
    return planned;
  };

  return {
    root, repo, env, sh, stub, put, orch, plan, orchPath: ORCH,
    orchAsync: (...args: string[]) => Bun.spawn([ORCH, ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" }).exited,
    hcCalls: () => read(hcLog),
    herdrCalls: () => read(herdrLog),
    liveHc: () => LIVE_HC(hcLog),
    store: (path: string) => read(`${repo}/.orch/r/${path}`),
    exists: (path: string) => existsSync(`${repo}/.orch/r/${path}`),
    units: () => table("units.tsv"),
    unit: (id: string) => table("units.tsv").find((u) => u.id === id),
    ledger: () => table("ledger.tsv"),
    /** 直接改 run.json：造出某个中间状态，或者升级前的旧账本 */
    editRun: (change: (s: Record<string, unknown>) => Record<string, unknown>) =>
      put(".orch/r/run.json", JSON.stringify(change(JSON.parse(read(`${repo}/.orch/r/run.json`))))),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

export type Rig = ReturnType<typeof makeRig>;
