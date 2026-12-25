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
- **`GLOSSARY.md` 和 `docs/adr/` 先不建**。套件的约定是有内容要写时才建。

## Comments

### 2026-12-25 接入

装了上游 688f28b 的全部 39 个，版本记在 `skills-lock.json`；配置在 `docs/agents/`；`AGENTS.md` 加了记录规则和用法。

验证：在本仓库里用 `claude -p` 加载 `domain-modeling`，确实先命中家目录的旧版；`orch config` 退出码 0，角色用的 skill 不受影响。在临时克隆里让 agent 改一个默认值，没提要留记录，它自己写了 `.scratch/<主题>/spec.md`，带规格和修改记录。

没验：`/grill-with-docs` 到 `/implement` 的整条流程还没在本仓库走过。
