export interface MessageParts {
  readonly task: string;
  readonly rules: string;
  readonly skills: readonly string[];
  readonly brief: string;
  readonly reportPath: string;
  readonly coordinator: string;
  readonly standing: string;
  /** 按评审校验的角色：任务 brief 的验收点，按编号附给 worker 逐条交代 */
  readonly acceptance?: readonly string[];
  /** worker 在另一台时，协调者机器在那台的 hc 名字；结果文件和追加文件都在协调者机器上。 */
  readonly reportVia?: string;
}

function remoteNote(via: string): string {
  return [
    `结果文件和协调者发给你的文件都在协调者的机器上，不在你这台。`,
    `写：先写到你这台的临时文件，再运行 \`hc file write --on ${via} <上面的路径> < <临时文件>\`；同目录的 .md 也这样写。`,
    `读：协调者发来的文件用 \`hc file read --on ${via} <路径>\`。`,
  ].join("\n");
}

export function buildMessage(p: MessageParts): string {
  const skills = p.skills.length > 0 ? p.skills.map((s) => `- ${s}`).join("\n") : "（无）";
  return [
    p.rules.trim(),
    `## SKILLS（开工前完整读这些文件并照做）\n${skills}`,
    `## BRIEF\n${p.brief.trim()}`,
    ...(p.acceptance
      ? [`## ACCEPTANCE（任务 brief 的验收点，逐条交代，一条不能漏）\n${p.acceptance.map((a, i) => `${i + 1}. ${a}`).join("\n")}\n\n结果文件的 coverage 按上面的编号逐条对应（写法见守则）。orch result 读结果时会核对，缺一条、多一条，结果都读不出来。`]
      : []),
    [`## REPORT\n任务 id：${p.task}（回报消息以它开头）\n结果文件：${p.reportPath}\n协调者地址：${p.coordinator}`, ...(p.reportVia ? [remoteNote(p.reportVia)] : [])].join("\n"),
    `## STANDING（常驻指令）\n${p.standing.trim()}`,
  ].join("\n\n");
}
