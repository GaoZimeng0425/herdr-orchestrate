# 写 brief

worker 看不到你和用户的对话，brief 是它唯一的信息来源。brief 就是你的产品。

## 格式

```
GOAL        一句话目标，陌生人不看聊天记录也能执行
SCOPE       能改的路径；不能改的路径；专属 worktree 与分支
CONTEXT     相关文件、PR 的指针；依赖的上游任务结果原文贴进来（worker 看不到兄弟任务）
ACCEPTANCE  可检查的验收标准，一行一条
VERIFY      要跑的命令；已知的坑；非零退出算失败还是本身就是要交的结果
TIMEBOX     大致时限；到点交部分结果并停下
FORBIDDEN   本任务特有的禁止事项（通用禁令已在角色守则里）
```

SKILLS、结果文件位置、协调者地址、standing.md 全文、技术方案里这个任务的那一节（见 design.md）由 `orch spawn` 自动附上，brief 里不写。本任务额外要读的 skill 用 `--skill <名>` 加。

- **哪一栏填不出来，就不准起这个 worker**：说明这件活还没想清楚，先补清楚或拆小。
- 按任务大小调整：一条命令的小活，压成一段话即可，但 GOAL、SCOPE、VERIFY 不能少；要评审的再加 ACCEPTANCE。
- ACCEPTANCE 一行一条、一条一个可检查的事实，别用分号把几件事塞进一行。`orch spawn` 起评审时按行切出验收点附给 reviewer：行首的 `-`、`1.` 会被去掉，比上一条缩进更深的行算上一条的续行。
- 项目的规格里已经写了验收条件（场景、用例）的，逐条抄进 ACCEPTANCE，一条一行，注明出自哪个文件。
- VERIFY 只圈这个任务新加和改到的测试，和计划里它的 `verify` 一致：每个要评审的提交都要完整跑一遍，圈宽了，每修一轮都要多等一次。全库扫描、别的任务的测试、整套测试放进计划里总的 `verify`，合好以后跑一次（见 store.md）。
- 这一遍由实现者用 `orch check` 跑（命令 `orch spawn`、`orch fix` 会给它，不用你写）：orch 记下提交号、过没过（没过的记下是哪一种）和输出，过了的，评审者在同一个提交上不重跑。同一个提交上整条没过满 2 次就不再跑（`CHECK_LIMIT`），只单独跑红的那几条；环境修好了的照常交，评审者会自己跑完整一遍。超时的（`VERIFY_TIMED_OUT`），本来就要那么久的话，把 `verify_minutes` 调大：之前超时的不算次数，也不再告诉评审者。项目要求 worker 用自己的命令建 worktree 的（`worktree = "none"`），在它自己建的那个里面运行也一样。实现者在另一台机器上、或者直接在仓库根目录里改的，用不了这条命令，评审者会自己再跑一遍。
- 要证明某条测试不再时红时绿，写明只连跑哪一条、跑几次，不写「VERIFY 连跑 N 次」。
- 带过滤条件的测试命令，自己先试一遍，看实际跑了几条：条件写错时一条都没跑，退出码也可能是 0。
- 很贵的验证（起真的应用、端到端、性能测量）写明谁跑、跑几次，比如「实现者跑一次，把命令、提交号、输出文件写进 evidence；评审者核对证据，不重跑」。不写，每个人都会从头跑一遍。自动起的评审会把任务 brief 的路径带给评审者；对整个编排都成立的，写进 standing.md。
- brief 存到 `.orch/<run>/briefs/<task>-<attempt>.md`，`units.tsv` 记它的路径。
- 重试不在旧 brief 上打补丁：写一份合并了新信息的新 brief，起新 worker。
- SCOPE 和 `plan.toml` 里这个任务的 `files` 对齐，不比它宽：`orch` 按计划里的 `files` 判断哪些任务不能同时改，brief 里多写的路径它看不见。

## 评审 brief

reviewer 由 `orch spawn <run> <task> reviewer --sha <head_sha> --task-brief <任务 brief> --brief <评审 brief>` 起在实现者的目录里：代码就是被评审的提交，依赖和编译缓存都在。所以 `--sha` 要是那个目录最新的提交，里面不能有没提交的改动，`orch check` 也不能还在里面跑（跑的是旧提交的会先停掉），不然 `orch spawn` 会拒绝，运行 `orch wait` 等它跑完；评审期间也不能让实现者动手，`orch tell` 会拦。

`--task-brief` 是起实现者用的那份 brief。orch 从它的 ACCEPTANCE 栏切出验收点，按编号附给 reviewer 逐条交代；评审 brief 里不用重抄。切不出验收点就起不了评审。

`orch result` 读评审结果时逐条核对，缺一条、多一条、判了 fail 却没有对应的 blocker 或 major、发现没有证据、提交号对不上，都退出 1，不裁定。照它打印的提示让原来的评审者补全；评错了提交的才重评。

你用 `orch fix --note`、`orch tell` 定过的事（驳回了哪条、改了什么要求），orch 会附给之后的评审者，评审 brief 里不用再写。

auto、bypass 级别下，实现者交了合格的结果，`orch wait` 自己写好评审 brief（`briefs/<task>-review-<n>-auto.md`：被评的提交、实现者的结果文件、验证命令，复审时还有上一轮的结果和两轮之间的 diff）并起评审。某一轮想让评审者额外看什么，事先写成 `briefs/<task>-review-<n>.md`（n 是第几次评审），它就用你写的。

自己写的评审 brief 只写这次评审额外的事。CONTEXT 写被评审的分支和 SHA、实现者的结果文件路径、上一轮的发现（复审时）；ACCEPTANCE 写这次要重点看的。

## standing.md（常驻指令）

编号清单，一行一条约束：落地方式、谁能合并、禁止的路径、验证门槛、升级规则……
`orch spawn` 每次起 worker 都自动附全文；给在跑的 worker 发追加内容（`orch fix`、`orch tell --note`）时也自动附在末尾。
发现自己第二次说同一句话时，先把它追加进 standing.md 再行动。
要全局暂停时，在最上面加一行 `STOP: <原因>`（见 failure.md）。
