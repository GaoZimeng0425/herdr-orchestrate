// brief 的栏名（references/brief.md），顶格，后面跟内容或换行。
const HEADINGS = ["GOAL", "SCOPE", "CONTEXT", "ACCEPTANCE", "VERIFY", "TIMEBOX", "FORBIDDEN", "REPORT", "STANDING"];
const NEXT_HEADING = new RegExp(`^(?:${HEADINGS.join("|")})(?=[ \\t]|$)`);
// 条目开头的列表符号：- * + 1. 2)，以及勾选框
const BULLET = /^\s*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;

const indentOf = (line: string) => line.length - line.trimStart().length;

/**
 * 任务 brief 的 ACCEPTANCE 栏，一条一个可检查的验收点。栏里每个非空行是一条，比上一条缩进更深的行是它的续行。
 * 没有这一栏，或栏里是空的，返回空数组。
 */
export function acceptanceItems(brief: string): string[] {
  const lines = brief.split("\n");
  const start = lines.findIndex((l) => /^ACCEPTANCE(?=[ \t]|$)/.test(l));
  if (start < 0) return [];
  const items: { indent: number; text: string }[] = [];
  const open = (indent: number, text: string) => items.push({ indent, text: text.replace(BULLET, "").trim() });
  const head = /^ACCEPTANCE[ \t]*/.exec(lines[start])![0];
  if (lines[start].slice(head.length).trim()) open(head.length, lines[start].slice(head.length));
  for (const line of lines.slice(start + 1)) {
    if (NEXT_HEADING.test(line)) break;
    if (!line.trim()) continue;
    const last = items.at(-1);
    if (last && indentOf(line) > last.indent) last.text += `\n${line.trim()}`;
    else open(indentOf(line), line);
  }
  return items.map((i) => i.text);
}
