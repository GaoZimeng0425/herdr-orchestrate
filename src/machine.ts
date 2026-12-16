// 跨机器的地址与命令拼装。hc 给远程对象的 id 都带「机器名/」前缀，本机的不带。

/** 在指定机器上执行；machine 为空时原样在本机执行。 */
export function onMachine(machine: string | undefined, argv: readonly string[], timeoutSec = 300): readonly string[] {
  return machine ? ["hc", "exec", "--on", machine, "--timeout", String(timeoutSec), "--", ...argv] : argv;
}

/** "gaozimeng-mbp/t9" → { machine: "gaozimeng-mbp", id: "t9" }；本机的 "t9" 没有 machine。 */
export function splitId(id: string): { readonly machine?: string; readonly id: string } {
  const i = id.indexOf("/");
  return i < 0 ? { id } : { machine: id.slice(0, i), id: id.slice(i + 1) };
}

/** 刚起的终端还没有真实 tab / pane id，Herdr 认 adopt: 形式；远程的要带机器前缀。 */
export function adoptIds(address: string): { readonly tab: string; readonly pane: string } {
  const { machine, id } = splitId(address);
  const prefix = machine ? `${machine}/` : "";
  return { tab: `${prefix}adopt:tb:${id}`, pane: `${prefix}adopt:p:${id}` };
}

export function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? `${home}/${path.slice(2)}` : path;
}

/** worker 回报用的协调者地址：从另一台发回来要带上协调者机器在那台的名字。 */
export function coordinatorAddress(coordinator: string, via: string | undefined): string {
  return via ? `${via}/${coordinator}` : coordinator;
}
