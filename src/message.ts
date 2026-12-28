export interface MessageParts {
  readonly task: string;
  readonly rules: string;
  readonly skills: readonly string[];
  readonly brief: string;
  readonly reportPath: string;
  readonly coordinator: string;
  readonly standing: string;
  /** 定好的技术方案里，这个任务要照做的那一节；整份在 file（已经写明怎么读） */
  readonly design?: { readonly part: string; readonly file: string; readonly review: boolean };
  /** 按评审校验的角色：任务 brief 的验收点，按编号附给 worker 逐条交代 */
  readonly acceptance?: readonly string[];
  /** 评审：这个任务自己的改动从哪个提交到哪个提交 */
  readonly range?: { readonly base: string; readonly sha: string; /** 合进来的别的任务的代码 */ readonly apart?: readonly { readonly name: string; readonly sha: string }[]; /** 这轮编排开始时主线的提交；旧账本没有 */ readonly start?: string };
  /** 评审：协调者在这个任务上定过的事，文件（已经写明怎么读）或一行话 */
  readonly decisions?: readonly string[];
  /** 实现者：最后那遍 verify 用哪条 orch 命令跑，最多跑几分钟。见 checks.ts */
  readonly check?: { readonly command: string; readonly verify: string; readonly minutes: number; /** 目录是它自己建的 */ readonly own?: boolean };
  /** 评审：orch 在被评的提交上跑过什么、过没过 */
  readonly ran?: readonly string[];
  /** 成功了不用发消息，见 state.ts 的 Worker.quiet */
  readonly quiet?: boolean;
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

function rangeNote(r: NonNullable<MessageParts["range"]>): string {
  const before = `${r.base.slice(0, 12)} 和它之前的是别的任务的代码，不在这次评审里。`;
  if (!r.apart?.length) return `## 评审范围\n这个任务的改动：\`git diff ${r.base} ${r.sha}\`。${before}${originNote(r)}`;
  // 直接 diff 会把合进来的也算上；按提交看，合并提交只看它怎么解决冲突
  return `## 评审范围\n这个任务的改动：\`git log -p --diff-merges=remerge ${r.base}..${r.sha} ${r.apart.map((x) => `^${x.sha}`).join(" ")}\`。${before}合进来的 ${r.apart.map((x) => `${x.name}（${x.sha.slice(0, 12)}）`).join("、")} 也是别的任务的代码，只看合并时怎么取舍的。${originNote(r)}`;
}

/** 起点只说明问题不是这个任务的；是早就有的，还是这轮前面的任务带来的，要拿整轮的起点来分。 */
function originNote(r: NonNullable<MessageParts["range"]>): string {
  if (!r.start) return "";
  const upto = [r.base, ...(r.apart ?? []).map((x) => x.sha)].join(" ");
  return `\n不在这个任务改动里的问题，看它是哪个提交带来的：\`git log --oneline ${upto} ^${r.start}\` 列出来的（可能一个都没有），是这轮编排开始以后进来的，算「前面任务带来的」；不在里面的才是「原来就有」。`;
}

/** 评审者只看得到任务 brief 和上一轮的结果；不告诉它，驳回了的会再报一遍，改过的要求会照旧的判。 */
const decisionsNote = (xs: readonly string[]): string => [
  "## 协调者的决定",
  "这个任务做的过程中，协调者定过下面这些，按先后排。先读完再评。它们和验收点、上一轮评审不一致的，以这里为准（前后不一致的，以后面的为准）：说了不用修的，不再报；改了要求的，按改后的判，coverage 的 evidence 里写明依据是哪一条。",
  ...xs.map((x) => `- ${x}`),
].join("\n");

const designNote = (d: NonNullable<MessageParts["design"]>): string => [
  d.review ? "## DESIGN（这个任务该照着做的技术方案）" : "## DESIGN（定好的技术方案，照它做）",
  d.part,
  `整体方向、没选哪些、为什么：${d.file}`,
  d.review
    ? "代码和它对不上的（换了方向，没用它定的库，存储或接口和写的不一样），报 major。方向没变、实现者在 deviations 里写明了的小调整，不报。"
    : "照着做不下去（库不支持、接口对不上、代价比写的大很多），按守则第 3 档停下来问，写清卡在哪、有哪几个办法，不自己换方案。方向不变的小调整自己定，写进 deviations。",
].join("\n\n");

const checkNote = (c: NonNullable<MessageParts["check"]>): string => [
  "## 最后验证",
  `改动全部提交以后${c.own ? "，在你自己建的 worktree 里" : ""}运行：\n${c.command}`,
  `它在你的目录里跑 \`${c.verify}\`，记下提交号、过没过和输出；过了，评审者就不用在同一个提交上再跑一遍；没过，报错的方括号里说是哪一种，后面写着怎么办，同一个提交上没过满 2 次就不再跑整条。最多跑 ${c.minutes} 分钟，运行它的工具时限给够，不够就放后台跑。中途断了，再运行一次同一条命令：还在跑的它接着等，不会另跑一份。${c.own ? "没建 worktree、直接在仓库根目录里改的用不了它，照 VERIFY 自己跑。" : ""}`,
].join("\n");

const ranNote = (xs: readonly string[]): string => ["## 已经跑过的", "orch 在你要评的这个提交上跑的，是程序的记录，不是实现者的自述：", ...xs.map((x) => `- ${x}`)].join("\n");

const QUIET_NOTE = "成功了不用发消息：提交好、写好结果文件就停下，orch 会看到并起评审。之后发给你的修复和指令也一样。失败、有问题要问的，照守则发那一行。";

export function buildMessage(p: MessageParts): string {
  const skills = p.skills.length > 0 ? p.skills.map((s) => `- ${s}`).join("\n") : "（无）";
  return [
    p.rules.trim(),
    `## SKILLS（开工前完整读这些文件并照做）\n${skills}`,
    `## BRIEF\n${p.brief.trim()}`,
    ...(p.design ? [designNote(p.design)] : []),
    ...(p.acceptance
      ? [`## ACCEPTANCE（任务 brief 的验收点，逐条交代，一条不能漏）\n${p.acceptance.map((a, i) => `${i + 1}. ${a}`).join("\n")}\n\n结果文件的 coverage 按上面的编号逐条对应（写法见守则）。orch result 读结果时会核对，缺一条、多一条，结果都读不出来。`]
      : []),
    ...(p.ran?.length ? [ranNote(p.ran)] : []),
    ...(p.range ? [rangeNote(p.range)] : []),
    ...(p.decisions?.length ? [decisionsNote(p.decisions)] : []),
    ...(p.check ? [checkNote(p.check)] : []),
    [`## REPORT\n任务 id：${p.task}（回报消息以它开头）\n结果文件：${p.reportPath}\n协调者地址：${p.coordinator}`, ...(p.quiet ? [QUIET_NOTE] : []), ...(p.reportVia ? [remoteNote(p.reportVia)] : [])].join("\n"),
    `## STANDING（常驻指令）\n${p.standing.trim()}`,
  ].join("\n\n");
}
