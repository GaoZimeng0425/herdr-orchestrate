# 账本

`orch init <run>` 在仓库根建 `.orch/<run>/`，并把 `.orch/` 加进 `.git/info/exclude`（所有 worktree 共用）。
**每个文件只有一个写者。**

| 文件 | 写者 | 内容 |
|---|---|---|
| `run.json` | `orch` 命令 | 级别（`mode`）、用户对项目启动命令的答复（`projectCommand`）、用户参与技术方案的程度和定下来的是哪一版（`design`）、有没有计划（`planned`）、这轮开始时主线的提交（`start`，用来分清旧问题和这轮带来的）、worker 地址、worktree、tab；只读角色起跑时的目录快照；评审检出的提交和它的代码指纹；整体验证合了哪些提交、过了哪些命令；你给每个任务补充、驳回、答复过什么（`decisions`，起评审时附给评审者）；你只读，换级别用 `orch mode` |
| `standing.md` | 协调者 | 常驻指令（见 brief.md） |
| `plan.toml` | 协调者 | 计划：任务、依赖、能改的路径；`orch plan` 校验（见下面） |
| `design.md` | 协调者 | 定好的技术方案：方向、没选的、用户定的、各任务照做的部分；`orch design` 校验（格式见 design.md） |
| `units.tsv` | `orch` 命令 | 一个任务一行，原地更新；你只读 |
| `briefs/` | 协调者 | `<task>-<attempt>.md` 起 worker 的 brief；`<task>-review-<n>.md` 评审 brief；`<task>-fix<n>.md`、`<task>-note<n>.md` 是发给在跑的 worker 的追加内容，由 `orch fix`、`orch tell` 写（见 protocol.md） |
| `results/<task>-<role>-<n>.json`，及同目录的 `.md` | 该任务这个角色的 worker | 结果文件，n 是这个角色第几次起 worker，每轮评审各留一份；`orch result` 读最新一轮，每次读到新内容另存一份到 `results/history/<task>-<role>-<n>.<k>.json`，修复覆盖了原文件也找得回上一版。架构师的分析是 `<task>-architect-<n>.md`。brief 里可以引用已经有的结果文件，不要自己指定 worker 往哪写，`orch spawn` 会拒绝。调研报告、要长说明的问题另写 `.md`（`<task>-<role>-q<n>.md`） |
| `results/<task>-check-<n>.log` | orch | 实现者每次运行 `orch check` 的完整输出；是哪个提交、过没过、没过是哪一种记在 `run.json` 里。跑完还没记上的，旁边有个 `.end` 写着结果，记好就删。同一个任务同时只跑一份：中途断了再运行，接着等原来那份；提交换了，先停掉旧的 |
| `followups.md` | 协调者 | 评审裁定为 minor、留到收尾一次修的条目：任务、文件:行、一句话、来自哪份结果文件 |
| `ledger.tsv` | `orch` 命令 | 评审结论和协调者的确认，只追加；你只读 |
| `gates.md` | 协调者 | 等用户拍板的事项 |
| `decisions.tsv` | 协调者 | 决策日志，格式按 show-me-your-work skill |

看现状用 `orch ready <run>`，不另存一份会过期的。

## plan.toml

协调者在定方案时写，`orch plan <run>` 校验；有问题就不生成任务清单，把问题一次列全。

```toml
goal = "2 个任务全部 verified，按 stack 交付"
setup = "bun install"
verify = "bun run typecheck && bun test"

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
verify = "bun test src/auth"

[[tasks]]
id = "profile"
title = "个人页"
role = "implementer"
deps = ["login"]
files = ["src/profile/"]
verify = "bun test src/profile"
```

- `goal`：一句话的完成条件，和定框时讲给用户的一致。
- `setup`：可以不写。整体验证时在新合出来的目录里先跑的命令，比如 `setup = "bun install"`。新目录里没有被忽略的文件，要用 `.env` 之类的也在这里拷过去。
- `verify`（最上面这个，不是任务里的）：可以不写。整体验证时只跑这一条，代替逐个重跑每个任务的 `verify`。几个任务的命令互相包含、或者跑一次要很久时写它，不然同一批测试会跑好几遍。它要盖住每个任务的 `verify` 查的东西，盖不住的用 `&&` 接在后面；`orch` 看不出盖没盖住，会把没单独重跑的列给你和最后的评审者。不写就逐个跑，一样的只跑一次；几个任务的命令不一样又没写它，`orch plan` 会提醒。
- 不要加「合到一起」「整体回归」这类任务：`orch verify` 就是做这个的，加了等于把同样的合并、测试、评审多做一遍。
- `[[acceptance]]`：整体验收标准，写用户能看到的结果，收尾时 `orch verify` 在合好的代码上逐条核对（见 landing.md「整体验证」）；`tasks` 写这条标准落在哪个任务上。没有任务认领的一条没有人会查，`orch plan` 会拒绝。没有可以不写。
- `[[tasks]]`：
  - `id`：字母、数字、`. _ -`，不超过 48 个字符。它会进分支名、worktree 目录名、结果文件名。`final` 留给整体验证用。
  - `role`：roles.toml 里的角色。
  - `deps`：必须先到 verified 的任务。不能依赖计划里没有的任务，不能成环。
  - `files`：能改的路径，相对仓库根；目录以 `/` 结尾，支持 `*` 和 `**`。带通配符的只算第一个通配符前面的目录，罩住下面的全部（`src/a*.ts` 和 `src/b*.ts` 算都改 `src/`）。
  - `verify`：能证明这个任务成了的命令，在仓库根目录跑，只圈它自己的测试：每个要评审的提交都会完整跑一遍。跑完不能在目录里留下没提交、也没被忽略的文件，不然 `orch check` 不记。整体验证时会在别的目录里再跑一遍，不要写死 worktree 的路径。
  - 架构师、调研、评审这类只读角色（`read_only = true`）不改文件，`files`、`verify` 可以不写。

每个任务的验收点不写在计划里，写在它的 brief 的 ACCEPTANCE 栏（见 brief.md）：起评审时 orch 从那里切出来，逐条核对。

`orch plan` 通过后，把计划里 `units.tsv` 还没有的任务追加进去，并列出没有依赖关系、又改同一批文件的任务对。加这项之前建的账本（`run.json` 里没有 `planned`）不要求有计划，`orch spawn` 照旧不拦。

## units.tsv

列：`id  title  role  deps  state  branch  worktree  terminal  attempts  brief`

任务行由 `orch plan` 按计划追加：没有依赖的是 `ready`，有依赖的是 `pending`，已有的行不动。之后每一步由命令推进：

| 命令 | 状态 |
|---|---|
| `orch spawn` | 评审 → `review`；其余 → `running`，并填好 `branch`、`worktree`、`terminal`、`brief`。给别的任务帮忙的只读角色（比如实现前先调研）不动这一行 |
| `orch result` 读到评审 | 通过 → `verified`（只有 `review` 状态的才变，又派出去改的不算）；要修 → `fixing`；其余等你处理，不变 |
| `orch accept` | `verified` |
| `orch mark` | `landed` / `failed` / `abandoned`；改判成要修是 `fixing`；用户要重开熔断或放弃了的是 `ready`，`attempts` 清零 |

`orch ready` 和 `orch spawn` 按这张表的 `state` 判断一个任务能不能起。

加这项之前建的账本（`run.json` 里没有 `tracked`）`orch` 不记，照旧手工改 `units.tsv` 和 `ledger.tsv`。

`deps` 多个用逗号分开。`attempts` 只记失败后的重新派发，起的时候带 `--retry`、或者上一个同角色的 worker 自己报了失败、没交结果就退出了（评审者退出不算），才加一：同一任务换角色（实现→评审）、换阶段（提案→实现）、修复轮都不带。

state 取值：`pending`（依赖未满足）→ `ready` → `running` → `review` → `fixing` → `verified` → `landed`；终态另有 `failed`、`abandoned`。`verified`、`landed` 算依赖已满足；`running`、`review`、`fixing` 算还占着文件。

`final` 这一行是 `orch verify` 起评审时加的，不在计划里，不占名额。

直接写进表里、不在计划里的任务，`orch ready` 单列出来，不查它的依赖和文件；会改代码的 `orch spawn` 不起，先补进计划和 `design.md`。

## 结果文件（worker 写）

```json
{"task":"A","role":"implementer","outcome":"succeeded|failed|blocked",
 "branch":"orch/login/A","head_sha":"abc123",
 "evidence":[{"cmd":"swift test","result":"42 passed"}],
 "skipped":["mutator 未安装，未跑"],
 "deviations":[], "followups":[], "questions":[]}
```

reviewer 另加 `"verdict"`、`"findings":[{"file","line","severity","summary","evidence"}]` 和 `"coverage":[{"n","status","evidence","reason"}]`（逐条对照任务 brief 的验收点，写法见 roles/reviewer.md）；`orch result` 读评审结果时会逐条核对。

`orch result` 核对格式：task 对得上、outcome、verdict、severity 都是规定的取值，不对就退出码 1，让 worker 只改格式、不改结论地重写。评审的结论由它判，照它打出来的那段行动：有 blocker 或 major、或者 verdict 是 `verifier-failed`，是要修；`verifier-blocked`、评审者自己报 failed 或 blocked，是结论不算数；没有要修的、但 coverage 里有 `unverifiable`，是有验收点没验，不算通过；只做了类型检查（`type-check-only`）的，是待确认；其余通过。minor 它会列成可以直接抄进 `followups.md` 的行。

## ledger.tsv

列：`task  branch  head_sha  verdict  conclusion  by  evidence`

`verdict` 是评审者报的验证深度，`conclusion` 是能不能算通过，两件事分开记。

verdict 取值：`live-verified`（在真实界面/真机上验证过）、`unit-test-verified`、`type-check-only`、`verifier-blocked`、`verifier-failed`。

conclusion 取值：`pass` 通过、`fix` 要修、`unverified` 有验收点没验、`confirm` 只做了类型检查、`blocked` 验证被挡、`stale` 评的不是分支最新的提交、`unchecked` 找不到任务的分支所以没法确认是不是最新、`tainted` 评审者的目录被改过、`accepted` 协调者确认（`evidence` 是理由）。只有 `pass` 和 `accepted` 算通过。

- 结论绑定 head SHA：**分支一有新 commit，旧结论作废**，重新评审。
- CI 绿只是证据之一，不算结论。改行为的任务要高于 `type-check-only` 才算 verified。
- `verifier-blocked` 不算通过；`verifier-failed` 派修复，不是再评一遍。

## gates.md

每条：问题、选项、用户不回答时的默认做法、被它卡住的任务。
