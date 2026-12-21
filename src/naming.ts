const ROLE_LABELS: Readonly<Record<string, string>> = {
  implementer: "实现",
  fixer: "修复",
  reviewer: "评审",
  explorer: "调研",
};

export function fill(pattern: string, vars: Readonly<Record<string, string | undefined>>): string {
  return pattern.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const v = vars[key];
    if (v === undefined) throw new Error(`模板 ${pattern} 里的占位符 ${whole} 没有对应的值`);
    return v;
  });
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function terminalName(run: string, task: string, role: string): string {
  const name = ["orch", slug(run), slug(task), slug(role)].filter(Boolean).join("-");
  return name.slice(0, 32).replace(/-+$/, "");
}

export function tabTitle(task: string, title: string, stage: string): string {
  if (stage === "done") return `${task} ${title} ✓`;
  if (stage === "failed") return `${task} ${title} ✗`;
  return `${task} ${title} · ${stage}`;
}

export function coordinatorTitle(run: string, mode: string): string {
  return `编排 · ${run} · ${mode}`;
}

export function paneTitle(role: string, attempt: number): string {
  const label = ROLE_LABELS[role] ?? role;
  return attempt > 1 ? `${label} #${attempt}` : label;
}
