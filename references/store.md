# 账本

`orch init <run>` 在仓库根建 `.orch/<run>/`，并把 `.orch/` 加进 `.git/info/exclude`（所有 worktree 共用）。
**每个文件只有一个写者。**

| 文件 | 写者 | 内容 |
|---|---|---|
| `run.json` | `orch` 命令 | 级别（`mode`）、有没有计划（`planned`）、worker 地址、worktree、tab；只读角色起跑时的目录快照；评审检出的提交和它的代码指纹；你只读，换级别用 `orch mode` |
| `standing.md` | 协调者 | 常驻指令（见 brief.md） |
| `plan.toml` | 协调者 | 计划：任务、依赖、能改的路径；`orch plan` 校验（见下面） |
| `units.tsv` | `orch plan` 追加任务行，协调者改 state、填其余列 | 一个任务一行，原地更新 |
| `briefs/` | 协调者 | `<task>-<attempt>.md` 起 worker 的 brief；`<task>-review-<n>.md` 评审 brief；`<task>-fix<n>.md`、`-answer<n>.md`、`-note<n>.md` 发给在跑的 worker 的追加内容（见 protocol.md） |
| `results/<task>-<role>-<n>.json`，及同目录的 `.md` | 该任务这个角色的 worker | 结果文件，n 是这个角色第几次起 worker，每轮评审各留一份；`orch result` 读最新一轮。brief 里不要自己写结果路径，`orch spawn` 会拒绝。调研报告、要长说明的问题另写 `.md`（`<task>-<role>-q<n>.md`） |
| `followups.md` | 协调者 | 评审裁定为 minor、留到收尾一次修的条目：任务、文件:行、一句话、来自哪份结果文件 |
| `ledger.tsv` | 协调者（抄自 reviewer 结果） | 评审结论 |
| `gates.md` | 协调者 | 等用户拍板的事项 |
| `decisions.tsv` | 协调者 | 决策日志，格式按 show-me-your-work skill |
| `status.md` | 协调者，每次从 units.tsv + ledger.tsv **重新生成** | 给人看的现状 |

## plan.toml

协调者在布置时写，`orch plan <run>` 校验；有问题就不生成任务清单，把问题一次列全。

```toml
goal = "2 个任务全部 verified，按 stack 交付"

[[acceptance]]
id = "A1"
text = "未登录点收藏，弹出登录框"
tasks = ["login"]

[[tasks]]
id = "login"
title = "登录接口"
role = "implementer"
deps = []
files = ["src/auth/", "src/api/login.ts"]
acceptance = ["未登录点收藏，弹出登录框", "登录后收藏成功"]
verify = "bun test src/auth"

[[tasks]]
id = "profile"
title = "个人页"
role = "implementer"
deps = ["login"]
files = ["src/profile/"]
acceptance = ["未登录访问个人页，跳到登录"]
verify = "bun test src/profile"
```

- `goal`：一句话的完成条件，和定框时讲给用户的一致。
- `[[acceptance]]`：整体验收标准，`tasks` 写这条标准落在哪个任务上。没有任务认领的一条没有人会查，`orch plan` 会拒绝。没有可以不写。
- `[[tasks]]`：
  - `id`：字母、数字、`. _ -`，不超过 48 个字符。它会进分支名、worktree 目录名、结果文件名。
  - `role`：roles.toml 里的角色。
  - `deps`：必须先到 verified 的任务。不能依赖计划里没有的任务，不能成环。
  - `files`：能改的路径，相对仓库根；目录以 `/` 结尾，支持 `*` 和 `**`。带通配符的只算第一个通配符前面的目录，罩住下面的全部（`src/a*.ts` 和 `src/b*.ts` 算都改 `src/`）。
  - `acceptance`：这个任务的验收标准，一行一条，写进评审 brief。
  - `verify`：能证明这个任务成了的命令。
  - 调研、评审这类只读角色（`read_only = true`）不改文件，`files`、`acceptance`、`verify` 可以不写。

`orch plan` 通过后，把计划里 `units.tsv` 还没有的任务追加进去，并列出没有依赖关系、又改同一批文件的任务对。加这项之前建的账本（`run.json` 里没有 `planned`）不要求有计划，`orch spawn` 照旧不拦。

## units.tsv

列：`id  title  role  deps  state  branch  worktree  terminal  attempts  brief`

任务行由 `orch plan` 按计划追加，`id`、`title`、`role`、`deps`、`state` 填好：没有依赖的是 `ready`，有依赖的是 `pending`。已有的行它不动。之后这张表归你：改 `state`，起了 worker 填 `branch`、`worktree`、`terminal`、`brief`。

`orch ready` 和 `orch spawn` 按这张表的 `state` 判断一个任务能不能起，所以先记账再行动：任务实际还在改，表里已经写了 `verified`，和它改同一批文件的任务就会被放出来。

`deps` 多个用逗号分开。`attempts` 只记失败后的重新派发：同一任务换角色（实现→评审）、换阶段（提案→实现）、修复轮都不加。

state 取值：`pending`（依赖未满足）→ `ready` → `running` → `review` → `fixing` → `verified` → `landed`；终态另有 `failed`、`abandoned`。`verified`、`landed` 算依赖已满足；`running`、`review`、`fixing` 算还占着文件。

直接写进表里、不在计划里的任务，`orch ready` 单列出来，`orch spawn` 不查它的依赖和文件。

## 结果文件（worker 写）

```json
{"task":"A","role":"implementer","outcome":"succeeded|failed|blocked",
 "branch":"orch/login/A","head_sha":"abc123",
 "evidence":[{"cmd":"swift test","result":"42 passed"}],
 "skipped":["mutator 未安装，未跑"],
 "deviations":[], "followups":[], "questions":[]}
```

reviewer 另加 `"verdict"`、`"findings":[{"file","line","severity","summary","evidence"}]` 和 `"coverage":[{"n","status","evidence","reason"}]`（逐条对照任务 brief 的验收点，写法见 roles/reviewer.md）；`orch result` 读评审结果时会逐条核对。

`orch result` 核对格式：task 对得上、outcome、verdict、severity 都是规定的取值，不对就退出码 1，让 worker 只改格式、不改结论地重写。评审的结论由它判，照它打出来的那段行动：有 blocker 或 major、或者 verdict 是 `verifier-failed`，是要修；`verifier-blocked`、评审者自己报 failed 或 blocked，是结论不算数；其余通过。minor 它会列成可以直接抄进 `followups.md` 的行。

## ledger.tsv

列：`task  branch  head_sha  verdict  by  evidence`

verdict 取值：`live-verified`（在真实界面/真机上验证过）、`unit-test-verified`、`type-check-only`、`verifier-blocked`、`verifier-failed`。

- 结论绑定 head SHA：**分支一有新 commit，旧结论作废**，重新评审。
- CI 绿只是证据之一，不算结论。改行为的任务要高于 `type-check-only` 才算 verified。
- `verifier-blocked` 不算通过；`verifier-failed` 派修复，不是再评一遍。

## gates.md

每条：问题、选项、用户不回答时的默认做法、被它卡住的任务。
