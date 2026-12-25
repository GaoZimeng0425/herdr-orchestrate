# herdr-orchestrate 协作规则

## 提交与推送

- 提交以后直接推送到 `origin`，不再询问。

## 写规则的规范

写进 `SKILL.md`、`references/`、`roles/`、讲解页的内容都按这些写。定下新的，就加到这里，写明日期。

- 用通用说法（「任务清单」「工单」），对任何来源都成立，不点名具体 app。`hc` 和 Herdr 是本项目的底座，照常写。（2026-12-25 用户定）
- 用户点名要做的事照做；觉得不值得，说一句，由用户改主意。规则里不给 agent 留「我看不必」的口子。（2026-12-25，起因见 `.scratch/named-orchestration/spec.md`）

## 每次改动都留下记录

改了规则（`SKILL.md`、`references/`、`roles/`、`roles.toml`）或代码（`bin/`、`src/`、`install.sh`）的行为，下面几样和改动一起推送。用户没敲 `/to-spec` 也要写；错别字、纯排版不用。（2026-12-25 用户定）

| 记什么 | 写在哪 |
|---|---|
| 规格：要解决什么、怎么定的、为什么、不做什么 | `.scratch/<主题>/spec.md`，小改几行就够；同一主题接着改，更新原来那份 |
| 修改：日期、改了什么、怎么验的、哪些没验 | 同一份规格末尾的 `## Comments`，每次追加一条 |
| 以后都要守的规矩 | 上面「写规则的规范」 |
| 难反悔、外人看了会奇怪、又确实有取舍的决定 | `docs/adr/`，按 `domain-modeling` |
| 落定的术语 | `GLOSSARY.md`，按 `domain-modeling` |

完成标准：只看仓库里的文件，就说得出这次改了什么、为什么、怎么验的。

## Agent skills

改本仓库用 Matt 套件（`mattpocock/skills`），装在 `.agents/skills/`，更新用 `npx skills update -p`。根目录的 `skills/` 是另一回事：那是编排发给 worker 用的，`install.sh` 会把它们链接到全局。

**用项目里的这一份**：家目录里可能有同名的旧版，Skill 工具会先命中它。加载后看 Base directory，不在本仓库里的，改读 `.agents/skills/<名>/SKILL.md`，照它做。

主流程：`/grill-with-docs` 把想法问透 → `/to-spec` 写规格 → 一个会话做不完的，`/to-tickets` 拆开 → `/implement`（里面用 `/tdd`，做完用 `/code-review`）。查 bug 从 `/diagnosing-bugs` 开始；拿不准用哪个，`/ask-matt`。

### Issue tracker

本地 markdown，提交进仓库：规格和工单都在 `.scratch/<主题>/`。见 `docs/agents/issue-tracker.md`。

### Triage labels

五个默认名字。见 `docs/agents/triage-labels.md`。

### Domain docs

single-context：根目录 `GLOSSARY.md` 加 `docs/adr/`，有内容要写时才建。见 `docs/agents/domain.md`。
