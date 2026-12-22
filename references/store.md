# 账本

`orch init <run>` 在仓库根建 `.orch/<run>/`，并把 `.orch/` 加进 `.git/info/exclude`（所有 worktree 共用）。
**每个文件只有一个写者。**

| 文件 | 写者 | 内容 |
|---|---|---|
| `run.json` | `orch` 命令 | 级别（`mode`）、worker 地址、worktree、tab；你只读，换级别用 `orch mode` |
| `standing.md` | 协调者 | 常驻指令（见 brief.md） |
| `units.tsv` | 协调者 | 一个任务一行，原地更新 |
| `briefs/` | 协调者 | `<task>-<attempt>.md` 起 worker 的 brief；`<task>-review-<n>.md` 评审 brief；`<task>-fix<n>.md`、`-answer<n>.md`、`-note<n>.md` 发给在跑的 worker 的追加内容（见 protocol.md） |
| `results/<task>-<role>-<n>.json`，及同目录的 `.md` | 该任务这个角色的 worker | 结果文件，n 是这个角色第几次起 worker，每轮评审各留一份；`orch result` 读最新一轮。brief 里不要自己写结果路径，`orch spawn` 会拒绝。调研报告、要长说明的问题另写 `.md`（`<task>-<role>-q<n>.md`） |
| `followups.md` | 协调者 | 评审裁定为 minor、留到收尾一次修的条目：任务、文件:行、一句话、来自哪份结果文件 |
| `ledger.tsv` | 协调者（抄自 reviewer 结果） | 评审结论 |
| `gates.md` | 协调者 | 等用户拍板的事项 |
| `decisions.tsv` | 协调者 | 决策日志，格式按 show-me-your-work skill |
| `status.md` | 协调者，每次从 units.tsv + ledger.tsv **重新生成** | 给人看的现状 |

## units.tsv

列：`id  title  role  deps  state  branch  worktree  terminal  attempts  brief`

`attempts` 只记失败后的重新派发：同一任务换角色（实现→评审）、换阶段（提案→实现）、修复轮都不加。

state 取值：`pending`（依赖未满足）→ `ready` → `running` → `review` → `fixing` → `verified` → `landed`；终态另有 `failed`、`abandoned`。

## 结果文件（worker 写）

```json
{"task":"A","role":"implementer","outcome":"succeeded|failed|blocked",
 "branch":"orch/login/A","head_sha":"abc123",
 "evidence":[{"cmd":"swift test","result":"42 passed"}],
 "skipped":["mutator 未安装，未跑"],
 "deviations":[], "followups":[], "questions":[]}
```

reviewer 另加 `"verdict"`、`"findings":[{"file","line","severity","summary","evidence"}]` 和 `"coverage":[{"n","status","evidence","reason"}]`（逐条对照任务 brief 的验收点，写法见 roles/reviewer.md）；`orch result` 读评审结果时会逐条核对。

## ledger.tsv

列：`task  branch  head_sha  verdict  by  evidence`

verdict 取值：`live-verified`（在真实界面/真机上验证过）、`unit-test-verified`、`type-check-only`、`verifier-blocked`、`verifier-failed`。

- 结论绑定 head SHA：**分支一有新 commit，旧结论作废**，重新评审。
- CI 绿只是证据之一，不算结论。改行为的任务要高于 `type-check-only` 才算 verified。
- `verifier-blocked` 不算通过；`verifier-failed` 派修复，不是再评一遍。

## gates.md

每条：问题、选项、用户不回答时的默认做法、被它卡住的任务。
