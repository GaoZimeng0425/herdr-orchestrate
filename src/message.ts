export interface MessageParts {
  readonly rules: string;
  readonly skills: readonly string[];
  readonly brief: string;
  readonly reportPath: string;
  readonly coordinator: string;
  readonly standing: string;
}

export function buildMessage(p: MessageParts): string {
  const skills = p.skills.length > 0 ? p.skills.map((s) => `- ${s}`).join("\n") : "（无）";
  return [
    p.rules.trim(),
    `## SKILLS（开工前完整读这些文件并照做）\n${skills}`,
    `## BRIEF\n${p.brief.trim()}`,
    `## REPORT\n结果文件：${p.reportPath}\n协调者地址：${p.coordinator}`,
    `## STANDING（常驻指令）\n${p.standing.trim()}`,
  ].join("\n\n");
}
