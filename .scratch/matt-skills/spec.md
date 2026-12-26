# 用 Matt 套件改本仓库，每次改动都留记录

Status: done

## Problem Statement

改编排规则时，为什么这么改、定了什么规矩、怎么验的，只留在当时的会话和提交说明里。换个会话、换台机器就看不到，同样的问题会重新讨论一遍。

## Solution

- 用 Matt 套件（`mattpocock/skills`）来改本仓库，整套装进项目的 `.agents/skills/`，`.claude/skills/` 放软链接。
- 每次改动都把规格、修改、规范写进仓库，规则在 `AGENTS.md`「每次改动都留下记录」。

## Implementation Decisions

- **只管本仓库**。编排在别的项目里跑的时候，不往那些项目写这类记录（用户选的）。
- **规格放本地文件，不用任务管理工具**。布局沿用用户其他仓库的做法：`.scratch/<主题>/spec.md`，提交进 git。
- **不放进根目录的 `skills/`**。那里的会被 `install.sh` 链接到全局、发给 worker；Matt 套件只在改本仓库时用。
- **不更新家目录里的旧版**。旧版的术语表叫 `CONTEXT.md`，新版叫 `GLOSSARY.md`，有别的仓库还在用旧名字，更新会影响它们。代价是 Skill 工具会先命中旧版，所以 `AGENTS.md` 写了怎么认、怎么改读项目里的。
- **`GLOSSARY.md` 先不建**。套件的约定是有内容要写时才建。`docs/adr/` 原本也这样，后来应用户要求补了最初的几条，见 Comments。

## Comments

### 2026-12-25 接入

装了上游 688f28b 的全部 39 个，版本记在 `skills-lock.json`；配置在 `docs/agents/`；`AGENTS.md` 加了记录规则和用法。

验证：在本仓库里用 `claude -p` 加载 `domain-modeling`，确实先命中家目录的旧版；`orch config` 退出码 0，角色用的 skill 不受影响。在临时克隆里让 agent 改一个默认值，没提要留记录，它自己写了 `.scratch/<主题>/spec.md`，带规格和修改记录。

没验：`/grill-with-docs` 到 `/implement` 的整条流程还没在本仓库走过。

### 2026-12-25 补上最初的 ADR

补了 `docs/adr/` 0001 到 0008，都是接入套件之前就定下的。只收同时满足「难反悔、外人会奇怪、确实有取舍」的。

来源是提交说明和 `docs/orchestrate-optimization-2026-12-19.md`。12 月 4 日初版的设计会话不在这台机器上，没找到原因的，在那一条里写明没记录。

没收的：minor 攒到收尾一起修、并发数和重试次数、各角色用哪个模型。这些随时能改，写在规则和配置里就够。

### 2026-12-26 不另设 `docs/changes/`

本地原来另有一套没提交的 `docs/changes/`，和 `.scratch/` 重复。用户定了只用 `.scratch/`：没修的问题搬到 `.scratch/orch-check-gaps/`，历史合进 `.scratch/early-changes/spec.md`。只动了文档，没跑测试。
