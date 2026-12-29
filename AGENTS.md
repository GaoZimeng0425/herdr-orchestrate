# herdr-orchestrate 协作规则

## 提交与推送

- 提交以后直接推送到 `origin`，不再询问。

## 写规则的规范

写进 `SKILL.md`、`references/`、`roles/`、讲解页的内容都按这些写。定下新的，就加到这里，写明日期。

- 用通用说法（「任务清单」「工单」），对任何来源都成立，不点名具体 app。`hc` 和 Herdr 是本项目的底座，照常写。（2026-12-25 用户定）
- 不跟某个规格框架绑定：规则里不点名，代码和配置里也不为哪一家单独写一份。项目用哪套流程、文件在哪、怎么收尾，由协调者读那个项目自己的 `AGENTS.md` / `CLAUDE.md`。（2026-12-26 用户定，见 ADR 0012）
- 用户点名要做的事照做；觉得不值得，说一句，由用户改主意。规则里不给 agent 留「我看不必」的口子。（2026-12-25，起因见 `.scratch/named-orchestration/spec.md`）
- 看事实就能判断的，写成脚本，由 `orch` 去查去拦；要理解意思才能判断的，才写进文档。（2026-12-25 用户定，见 ADR 0002）
- `orch` 的每个报错都带 `code` 和 `message`：`code` 说是哪一种错，`message` 说具体是哪个、下一步做什么，让 agent 一眼看出是什么问题。原因不同就是不同的 `code`，加在 `src/errors.ts` 里；不靠加开关、加字段去补说明。（2026-12-28 用户定，见 ADR 0013）

## 测试

只跑这次改动那条链路上的，不跑全量。（2026-12-25 用户定）

- 改完运行 `bun test --changed`；已经提交了的，`bun test --changed=<改动前的提交>`。它按依赖关系挑单元测试。
- 改了 `orch` 的行为，在对应的 `src/*.e2e.test.ts` 里加一条或改一条，`--changed` 就会跑那个文件。没动过的端到端测试它不会挑：那些测试另起进程跑 `orch`，依赖关系看不出来。
- 全量（`bun test`，约 10 分钟）只在用户点名时跑；`/implement` 说的「最后跑一遍全量」在这里不适用。
- 汇报时写明跑了哪些、没跑全量。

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

主流程：`/grill-with-docs` 把想法问透 → `/to-spec` 写规格 → 一个会话做不完的，`/to-tickets` 拆开 → 逐张 `/implement`，或整份交给 `/implement-spec` 并行做（里面用 `/tdd`，做完用 `/code-review`）→ 同一会话里 `/retro` 收尾。查 bug 从 `/diagnosing-bugs` 开始；大到路还看不清的，先 `/wayfinder`；拿不准用哪个，`/ask-matt`。

### Issue tracker

本地 markdown，提交进仓库：规格和工单都在 `.scratch/<主题>/`。见 `docs/agents/issue-tracker.md`。

### Triage labels

五个默认名字。见 `docs/agents/triage-labels.md`。

### Domain docs

single-context：根目录 `GLOSSARY.md` 加 `docs/adr/`，有内容要写时才建。见 `docs/agents/domain.md`。
