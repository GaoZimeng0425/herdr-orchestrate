# 编排模式优化：调研结果与改造方案

> 状态：调研完成，方案未实施。
> 基准：herdr-orchestrate @ `7dd271d`；账本快照取于 2026-12-19。

目录：0 结论，1 背景与范围，2 调研结果，3 现状诊断，4 改造方案，5 不采纳的做法，附录。

## 0. 结论

- 可以优化。最该改的不是调度，而是返工的轮次，以及 worker 这一侧的需求澄清。
- 本仓库的 `orchestrate` skill 是 pstack `poteto-mode` 里 Orchestrate 剧本的移植版。那个剧本现在的版本里多出来的做法，就是移植后落下的差。
- Orca 的编排做法和本仓库基本一致，可借的少。OpenSpec、superpowers、Matt Pocock 的 skills 的价值在 worker 这一侧。
- 下面每条建议都对应 octok-client 两轮账本里能看到的问题，见第 3 节。
- 建议分三批，见第 4 节。第一批四条都只改文档和配置，证据最硬。

## 1. 背景与范围

| 参考对象 | 是什么 | 看的版本 | 和本仓库的关系 |
|---|---|---|---|
| pstack `poteto-mode` | `cursor/plugins` 仓库里的一个插件，含一个 Orchestrate 剧本和一个同名 `orch` 脚本 | `~/Downloads/cursor-plugins/pstack`，来自 `cursor/plugins` @ `53e579f` | 本仓库由它的 Orchestrate 剧本移植而来 |
| Orca | Stably AI 的开源桌面应用，让多个编码 agent 各在自己的 worktree 并行，并提供 CLI、MCP、skill 让一个 agent 驱动其他 agent | GitHub `stablyai/orca` @ `e93a7c9` | 同类工具 |
| Matt Pocock 的 skills | 一套分「用户指挥的命令」和「模型自主的纪律」两层的 skill | GitHub `mattpocock/skills` @ `349eb10` | 参考 worker 怎么被使用 |
| superpowers | 一套 skill，核心是子代理驱动开发（SDD） | GitHub `obra/superpowers` @ `522986d` | 参考 worker 怎么被使用；`octok-platform/.superpowers/sdd/` 里有它真实跑过的产物 |
| OpenSpec | 规格驱动的开发流程：提案、规格增量、任务清单、归档 | GitHub `Fission-AI/OpenSpec` @ `b63cc4f` | octok-client 已经在用 |

做法：pstack 读本地快照；其余四个浅克隆到临时目录，由只读子代理逐个文件读并给出处。账本数据取自 `~/Documents/Antalpha/octok-client/.orch/` 下的 `mobile-bugs-1207` 和 `tui-batch` 两轮。

本仓库此前已落地的相关改动：按角色配置 model 和 effort（`d6a32d8`）、沟通协议 `references/protocol.md`（`e6fccfb`）、worker 起在另一台机器（`7dd271d`）。

## 2. 调研结果

### 2.1 pstack

#### 移植对照

| pstack 的 Orchestrate 剧本 | 本仓库 |
|---|---|
| 步骤 Frame、Install the runtime、Pilot、Scale、Drain、Land、Close | SKILL.md 第 1 到 6 步 |
| brief 九栏，GOAL 到 STANDING | `references/brief.md` 的七栏；REPORT 和 STANDING 由 `orch spawn` 自动附 |
| `preferences.md`，每次派发逐字带上 | `standing.md`，由 `orch spawn` 自动附全文 |
| `units.tsv`、`ledger.tsv`、`gates.md`、`decisions.tsv`、`status.md` | 同名文件 |
| 五档评审结论、重试表、熔断、STOP 线、什么时候问人 | `references/store.md`、`references/failure.md` |
| Task 子代理、云端 agent | hc 起的独立终端，可以在 Herdr 里看 |

#### 剧本里有、本仓库没有的做法

出处均为 `skills/poteto-mode/playbooks/` 和 `skills/poteto-mode/SKILL.md`。

1. **完成是队列事件，不是打断。** 收到完成通知先 `orch inbox push`，回头继续手上的事；在四个时点批量 drain；drain 里不细看 diff（`orchestrate.md`）。
2. **验证按单元的代价分级。** VERIFY 只是一条便宜的命令时，worker 自己跑并报告输出，协调者抽查回执；只有验证昂贵、靠判断、或影响面大的单元才派专门的评审者，而且评审者要和实现者用不同的模型家族（`orchestrate.md`，Verification 一节）。
3. **落地是连续的。** 第一个单元通过就开始集成，不是一个收尾阶段（`orchestrate.md`，步骤 6）。
4. **patch-id 规则。** rebase 之后 patch-id 没变，代码层面的评审结论保留，只重跑可合并性检查和 CI（`autopilot-stack.md`）。
5. **定期审计。** 大约每 30 分钟重读剧本和目标，对照检查有没有跑偏；只把副作用算作进度：提交、推送、PR 和检查的变化、账本里的报告；过了预期时间还没有副作用的，当作卡死，立刻换人（`autopilot-full.md`、`autopilot-stack.md`）。
6. **活性判断。** 不要为了查看状态去 resume 一个 agent；转写的修改时间不是活性；静默死亡的，在收件箱里补一条事后分析；协调者自己的工具连续失败几次也要停，把接手说明写进持久状态（`orchestrate.md`，Liveness and failure 一节）。
7. **抽查 brief。** 每一波抽一份 worker brief 检查，因为 brief 的质量在一轮后期会下降（`orchestrate.md`，The brief 一节）。
8. **不要连续 resume 同一个 brief。** 指令会随 resume 丢失，应该带着合并后的范围起一个新 worker（`orchestrate.md`）。
9. **提问前先分类。** 要问「用哪个做法」之前，先看答案是不是跑一下就能知道的事实；是，就不该问人，去做个原型让结果说话。可逆的事不要停下来等人（`SKILL.md`）。
10. **评审之后由协调者裁定。** 评审者只负责找问题，协调者把每条发现分成立即修、待定、记下、驳回四类并写明理由。原话：「如果评审者发现的都是挑刺和风格偏好，代码多半没问题，直说就好」「立即修超过 5 条，多半是没筛够」（`skills/interrogate/references/lead-judgment.md`）。

本仓库有、pstack 这个剧本没有的：worker 可以向协调者提问（pstack 里 worker 问不了，所以它说「含糊的 brief 会安静地失败」）；按角色配模型和 effort；Herdr 的 tab 就给人看的白板。

#### 评审者的提示词

`skills/interrogate/references/reviewer-prompt.md` 和 `rubric.md`：

- 先写一段「意图」，评审者判断代码有没有达成意图，不质疑意图本身。
- 每条发现分三档：`critical`（会造成错误、丢数据、安全问题或根本性的行为错误）、`warning`（设计或可维护性问题，现在没坏但以后会疼）、`nit`（风格、命名）。
- 每条发现要有位置、问题、证据，可选建议。
- 明确写了「没发现问题就说没发现，然后停下；空的评审是合法结论」，以及不要报走不到的假设性问题、不要因为自己会换种写法就要求重写。
- 检查的六个面：正确性、根因还是症状、结构、验证、复杂度、安全。

#### orch 脚本

`skills/poteto-mode/scripts/orch/` 下的 `orch.ts` 和 `store.ts` 只管记账，不起也不等任何东西。命令有 `unit add`、`unit set`、`ledger record`、`ledger check`、`inbox push`、`inbox drain`、`frontier set`、`status`。账本是普通的 TSV 和 JSON，不用这个命令也读得了。本仓库的 `orch` 正相反：管起终端和发消息，账本由协调者手改。

#### 其他 skill

| skill | 做什么 |
|---|---|
| `swarm` | 把 N 个并行 worker 按切片分出去，或者让它们跑同一个 brief 竞争；父级聚合后出一份报告。报告只有三种状态：`PASS`、`ISSUES`、`BLOCKED`，都要带证据 |
| `arena` | 同一个任务让 N 个候选并做，先定 3 到 6 条评分标准，再由另一个模型家族的裁判交叉打分，选一个做底，把其他候选的长处嫁接进去，最后验证 |
| `interrogate` | 每个模型一个评审者，同一份提示词和评分标准；两个以上模型独立提出的发现最可信；最后由协调者裁定 |
| `tdd` | 修 bug 时先写一条会失败的回归测试；写不出好测试时宁可不写新测试，改用最近的验证手段；最后的回复要报证据，不只报结果 |

### 2.2 Orca

出处：`skills/orchestration/`、`src/cli/orchestration/`。

| 方面 | 做法 |
|---|---|
| 接口 | 命令覆盖 run、task、worker、消息（`send`、`reply`、`check`、`inbox`、`ask`）、派发、审批、决策门。`ask` 阻塞到有答案，最长 30 分钟 |
| 概念 | Run 绑定协调者终端；Task 有 spec、依赖、父任务、状态；Dispatch 是一次派发，用 `--retry-of` 串成重试链；Worker 另有三个正交的状态：任务结论、终端去留、是否活着；Gate 是挂在任务上的决策记录，不是权限墙 |
| 谁能改状态 | 每次改动带调用者终端的身份，由宿主校验；改状态归协调者，写进度备注归 worker，两者互斥；worker 用 `worker_done` 结算自己的任务 |
| 隔离 | worktree 只用 git 的：沿用当前的、建子级的、建顶层的，绝不 `git init` 用户的文件夹。同一工作区继续干活用 `send`，不新开 worker |
| 并行 | 一条 shell 命令同批起大约 4 个以内，每个用自己的 spec 文件和回执文件；缺回执按结果未知处理，不盲目重发 |
| 评审 | 评审是独立的新 worker。没有内置的评审和自动合并的状态机，`merge_ready` 只是一种消息 |
| 消息 | 邮箱模型。回执只证明已存入；回执里带 `next`，也就是下一步该敲的命令。worker 的结论经校验后写进 Task 的 result，并标明来源是 worker 的自报 |
| 失败 | 所有改动共用一个请求号，重试是重放而不是重发。同一条重试链上派发失败 3 次就熔断，worker 自己报的失败不计入；熔断后只有用户明示才能重开同一个任务。沉默、超时、无法证实，都不等于进程已退出 |
| 给协调者的规矩 | 起完 worker 就结束这一轮，由 Orca 来叫；不轮询；不直接往 worker 终端里写；答案从任务里推不出来时先让 worker 挂起，再问用户；活性无法证实时停止自动恢复，如实报告 |

和本仓库一致的：起完后等通知、每个结果派独立评审、3 次熔断、并行 4 个左右。

### 2.3 Matt Pocock 的 skills

- **两层分类。** 人敲的命令负责编排流程（`implement-spec`、`to-spec`、`to-tickets`、`wayfinder`、`grill-me` 等），模型可以自己触发的负责可复用的纪律（`tdd`、`code-review`、`research`、`diagnosing-bugs` 等）。前者可以调后者，反过来不行。
- **`implement-spec`。** 读任务图，可选先派一个探索子代理把笔记写进共享目录；每张 ticket 起一个全新的实现者，各有自己的 worktree；有人负责合并；frontier 推进就补位；收尾时跑 `code-review`，所有问题由一个全新的实现者一次修完。
- **`code-review`。** 两个并行的子代理，一个查规范，一个查规格，分开报告，理由是「分开报，一轴就不会掩盖另一轴」。查规格的每条发现要引用规格原文。
- **只给指针。** 给子代理的是 spec、ticket、研究笔记、commit 的路径，不是转述。每次派发都要求一个全新的上下文。
- **产物。** spec 有八段，规定不写文件路径和代码；ticket 有四栏：做什么、被谁阻塞、状态、验收标准，大小以「一个全新的上下文装得下」为准；`GLOSSARY.md` 放共享术语。
- **质量门。** 三道：自动检查、自动评审、人工评审；每个循环跑几次不过就交给人。多 worker 抢任务用「先认领再干活」。
- 没有找到按角色选模型的做法。

### 2.4 superpowers

出处：`skills/subagent-driven-development/` 及其模板文件。

| 方面 | 做法 |
|---|---|
| 计划 | 放在 `docs/superpowers/plans/`，头部有目标、架构、全局约束、评审重点。任务的粒度是「有自己的测试周期、值得单独过一道评审的最小单元」 |
| 每个任务的循环 | 实现者、报告、评审包（基准到当前提交的完整 diff）、评审者、不过就进修复循环、记账。全部做完后用最强模型对整条分支终审 |
| 实现者的提示词 | 显式指定模型、brief 路径、场景上下文、开工前先问的问题、步骤、不许派子代理、升级规则、自检清单、报告格式 |
| 评审者的提示词 | brief 路径、全局约束逐字、报告路径、基准和当前提交、diff 文件路径、只读、明写「报告是不可信的声明」、不许派子代理。输出是规格判定，加 Critical、Important、Minor 三档 |
| 回复 | 详细内容写进报告文件，回复不超过 15 行：状态（`DONE`、`DONE_WITH_CONCERNS`、`BLOCKED`、`NEEDS_CONTEXT`）、提交、一行测试摘要、疑虑、报告路径 |
| 账本 | 每个计划一个 `.superpowers/sdd/` 目录：`progress.md`、brief、报告、diff 包。完成行带 commit 区间。压缩之后「信账本和 git log，胜过信自己的记忆」 |
| 修复循环 | 上限 5 轮。前 3 轮把发现原文发回原实现者，第 4、5 轮换更强的模型起一个新实现者，还不行就由协调者逐条裁定是搁置还是执行，并记账 |
| 哪些必须重派 | 规格不通过、任何 Critical 或 Important、被证实的无法验证项。Minor 不进循环，记下来交给终审分诊。实现者的自检不能代替评审 |
| 复审 | 只做增量：核对上一轮的发现是否解决，以及修复有没有带来新破坏 |
| 模型 | 机械任务用便宜的，集成用标准的，架构和终审用最强的，评审按 diff 的风险定档。原话：「轮次的成本胜过 token 的单价」，便宜模型常常要多花两三倍轮次 |
| 上下文 | brief、报告、diff 包都走文件，不贴内容；不让子代理读整个计划；不贴历史对话 |
| hook | 只有一个会话启动时的 hook，把入口 skill 注入上下文；没有在工具调用前后强制的 hook |

`octok-platform/.superpowers/sdd/progress.md` 是它的一次真实运行：每行任务带 commit 区间和评审结果，Minor 标成「攒到最后统一修，不阻塞」；有一处记录了 haiku 实现者的报告写了无关内容，评审者改看 diff 判定。

### 2.5 OpenSpec

出处：`skills/`、`schemas/`、`docs/`。

| 方面 | 做法 |
|---|---|
| 流程 | 探索（可选）、提案、应用、验证（可选）、归档。一个变更的产物放在 `openspec/changes/<名字>/` 下 |
| 产物 | `proposal.md`：为什么、改什么、涉及哪些能力、影响。`specs/<能力>/spec.md`：规格增量。`design.md`：上下文、目标与非目标、决定、风险。`tasks.md`：编号分组的勾选任务 |
| 规格的写法 | 一条需求写一个行为；每条需求至少一个场景；场景用 WHEN、THEN 写。判断标准是「一个没看过代码的测试人员能不能判断它过了」。每一句场景都是一个潜在的测试用例 |
| 规格 | 新增、修改、删除、改名分四段。修改必须整块复制后再改，只写一部分会在归档时丢细节 |
| 任务 | 只有勾了才算完成；按依赖排序；每个任务必须写明怎么验证；每一组自带测试和文档 |
| 实现者的规矩 | 停下来问的条件是白名单：任务不清、实现暴露了设计问题、超出规格、被错卡住、用户打断。并且「绝不悄悄缩小、推迟或简化掉规格里写明的行为」 |
| 什么时候问人 | 会实质改变范围、可观察行为或验收标准的，先问；小细节自己假设，但要记录在设计里 |
| 并行 | 归档就是合并：两个变更碰到同一个能力就算冲突，按代码库里实际实现了哪个、以及时间先后来裁决。已知缺陷：后归档的会覆盖先归档的，没有警告 |
| 校验 | `openspec validate`，`--strict` 把警告升级为失败，`--archived` 要求任务全部勾完 |

### 2.6 五家对照

| 维度 | pstack | Orca | Matt | superpowers | OpenSpec |
|---|---|---|---|---|---|
| 先想清楚 | 剧本路由，`architect`、`arena`、`interrogate` | spec 必须自含目标、约束、范围、完成证据 | `to-spec`，`to-tickets`，`implement-spec` | 头脑风暴，写计划，SDD | 探索，提案，应用，归档 |
| 调度 | 滚动窗口，收件箱批量处理 | 批量 4 个以内，重试链 | 按阻塞关系排成 frontier，完一个补一个 | 一条回复里的多个派发即并行 | 按依赖排序 |
| worker 的上下文 | 文件指针，常驻指令逐字带 | `body-file`、`spec-file` | 只给指针，每张 ticket 一个新上下文 | 全部走文件，不读整个计划 | 先读全部产物，从磁盘重读 |
| 评审 | 按单元代价分级，换模型家族 | 独立新 worker | 规范和规格两个并行子代理 | 任务评审，增量复审，全分支终审 | 验证报告，不阻塞 |
| minor | 协调者裁定四档 | 未找到 | 一个新实现者一次修完 | 不进循环，攒到终审 | 未找到 |
| 返工上限 | 重试两次后放弃重规划 | 重试链 3 次熔断 | 几次不过就交人 | 5 轮，之后裁定 | 未找到 |
| 账本 | `units.tsv`、`ledger.tsv`、收件箱，由 orch 写 | Run、Task、Dispatch、Worker，由 CLI 写 | ticket 的状态字段 | `progress.md`，带 commit 区间 | `tasks.md` 勾选，CLI 校验 |
| 模型分级 | 按角色，按难度 | 未找到 | 未找到 | 机械、集成、架构三级 | 未找到 |

## 3. 现状诊断

数据口径见附录 A。

### 3.1 两轮的数据

| | `mobile-bugs-1207` | `tui-batch` |
|---|---|---|
| 时间 | 2026-12-07 17:01 到 12-08 17:45 | 2026-12-07 12:02 到 12-08 18:23，快照时未跑完 |
| 任务 | 33 个，31 个 landed，2 个 abandoned | 13 个，1 个 verified，其余在跑、待起、修复或放弃 |
| 任务类型 | 手机端的小修复 | 终端客户端的功能 |
| 非评审 brief | 30 份，七栏全齐 | 22 份，其中 7 份是 `MERGE-*`、`GATE-FIX-*` 类，共 8 份缺 VERIFY |
| 评审次数 | 31 次，覆盖 30 张票，平均每张 1.0 轮 | 22 次，覆盖 10 张票，平均每张 2.2 轮，最多 4 轮 |
| 评审结论 | 24 次 unit-test-verified，7 次 type-check-only | 14 次 unit-test-verified，4 次 type-check-only，4 次 verifier-blocked |
| 查出 blocker 或 major 的评审 | 7 次，major 共 9 个，blocker 0 个 | 12 次，major 共 21 个，blocker 2 个 |
| 只有 minor 的评审 | 24 次 | 9 次 |
| 零发现的评审 | 0 次 | 1 次 |
| minor 总数 | 85 个 | 78 个 |
| 写明「CPU 紧，不跑 cargo」的评审 brief | 0 份 | 11 份，共 22 份 |
| `status.md` | 没有生成 | 没有生成 |

另有两类数字不来自账本文件。一类来自会话记录，统计到 2026-12-07：worker 主动发给协调者的消息里，约 55 条是完成通知，约 15 条是提问或卡住，没有一条是中途进度。另一类是人工归类：tui-batch 首轮评审的 19 个 major 和 blocker 里，14 个是代码正确性问题，3 个是意图和规格不一致，2 个是实现者自述与实际不符。

### 3.2 七个现象

1. **只有 minor 也触发整轮返工。** AAA-11892 在 2026-12-07 13:48 到 15:56 之间评了 4 轮：第 1 轮 1 个 major 加 7 个 minor，第 2、3 轮各只有 2 个 minor，第 4 轮零发现。后两轮各多花了一次修复和一次评审。另一边，mobile-bugs 的 31 次评审每次都带 minor，协调者都当作通过，一轮就落地了。两轮的做法不一致，因为 skill 里没规定。
2. **结果文件的路径是固定的，会互相覆盖。** `orch` 给每轮评审的路径都是 `results/<任务>-reviewer.json`。协调者只能在评审 brief 里另写一个路径，于是出现 `AAA-11476-reviewer-2.json` 这样的文件；`AAA-11476-reviewer-2.json` 和 `AAA-11478-reviewer-2.json` 的 `deviations` 里，评审者自己写明「brief 指定的路径和 REPORT 段的默认路径不一致，没有覆盖上一轮」。
3. **阶段被记成了重试。** AAA-12336 在 `units.tsv` 里是 `attempts=3`，实际是出评估报告、出范围文档、实现三个阶段，没有一次失败，离 3 次熔断只差一步。AAA-12522 的 `attempts=2` 是两次提案。
4. **机器忙的时候评审被降级。** tui-batch 有 11 份评审 brief 写着「CPU 紧，不跑 cargo，以实现者结果文件为证」。结果是 4 次 verifier-blocked，评审者只读代码，测试红绿靠实现者的自述。协调者还手工给 worker 发过「CPU 被编译抢满，现在开始排队」和「磁盘已腾出」这类消息。
5. **提案阶段存在，但没有角色也没有状态，决定是一条一条到的。** AAA-12522 的第一份 brief 就是「只提案，不实现」，方向在提案阶段被 owner 否决，21 分钟后重新提案，这一步是便宜的。贵的是后面：开工后 25 分钟内 owner 定了三轮，协调者分三条消息转达；评审后的修复轮里 worker 又停下来问了一次；从第一份 brief 到最终结果文件是 9 小时 18 分。AAA-12336 走的是评估、范围、实现。AAA-11476 报的是「blocked: propose done，waiting for the owner」。这些都是协调者借 `blocked` 消息和 attempts 硬凑出来的。
6. **实现者的自述不可靠。** AAA-12336 的结果里写「无新越线」，评审实测 `just fn-size` 会红。AAA-11482 的 `tasks.md` 勾了「测试并实现」，实际没有对应的测试。ub-mode 里的 crapper、dryer、mutator 三个工具没装，AAA-11480 的结果里如实记了跳过。
7. **账本靠手改。** `status.md` 两轮都没生成。协调者手工拼的一条消息开头带进了 `tr: Illegal byte sequence` 这行报错（`msg-12522d.md`）。落地拖到了后期，出现了 7 份 `MERGE-*`、`GATE-FIX-*` 任务的 brief，全都没有 VERIFY 栏。

评审不能省的证据：tui-batch 首轮的 19 个 major 和 blocker 里，14 个是真正的代码问题，比如 Linux 上 clippy 必红、Windows 上路径处理出错、切换会话后旧应答串到新会话、文件恢复会丢掉用户手改的内容。

## 4. 改造方案

每条写四件事：证据、来源、改法、怎么算改好。

### 4.1 第一批

只改文档和配置。

#### P0-1 评审后加一道裁定，minor 不进返工循环

- **证据**：现象 1。
- **来源**：superpowers 的 `fix-loop.md`，Minor 不进循环，记下后交给终审分诊；pstack 的 `lead-judgment.md`，四档裁定，全是挑刺就直说。
- **改法**：
  - `roles/reviewer.md`：findings 每条带 `evidence`，写能走通的路径或命令的输出；三档严重度给出定义；写明零发现是合法结论，不凑数。
  - SKILL.md 第 4 步：评审有发现时先裁定。blocker 和 major 进修复轮；minor 记进账本的 followups，任务照常 verified。skill 里目前是「评审有问题就发回原实现者」，没有门槛。
  - 全部任务 verified 之后加一步收尾清理：把攒下的 minor 合成一份清单，派一个 worker 一次修完，只验证一次。
  - 项目要求 minor 也必须修的，在 `standing.md` 里写明，仍然攒到收尾一次修。
- **怎么算改好**：某轮编排里，只因为 minor 而起的新评审轮数为 0；收尾清理只评一次。

#### P0-2 结果文件带轮次，阶段不算重试

- **证据**：现象 2、3。
- **来源**：Orca 把 Task 和 Dispatch 分开，重试靠 `--retry-of` 链。
- **改法**：
  - `src/cli.ts` 的 `deliver`：结果文件改成 `results/<任务>-<角色>-<轮次>.json`，轮次 orch 本来就有。
  - `orch result` 默认读最新一轮，没有轮次号的旧文件也认。
  - `orch spawn` 发现 brief 里写了别的 `results/*.json` 路径就报错，避免两处路径并存。
  - `attempts` 只记失败后的重新派发。同一任务换角色、换阶段不计数。
- **怎么算改好**：同一任务多轮评审的结果文件都还在；`attempts` 等于失败重试的次数。

#### P0-3 worker 的提问规则收紧

- **证据**：约 15 条提问或卡住的消息；AAA-11892 开工 47 分钟就交了两份问题文件。
- **来源**：OpenSpec 的提案 skill，会实质改变范围、可观察行为或验收标准的才先问，小细节自己假设并记录；`apply` skill 的暂停条件白名单。pstack 的「提问前先分类」。
- **改法**：`roles/` 下四个守则的提问那一条改成三档。
  1. 能靠读代码、查文档、跑命令知道的事实，自己查，不问。
  2. 不改变任务范围、用户可见行为和验收标准的小决定，按最合理的做，写进结果文件的 `deviations`。
  3. 会改变范围、可见行为或验收标准的，或者涉及不可逆操作的，停下来问，附上选项、每个选项做错了用户会看到什么、自己的倾向。
  - 第 3 档仍然不猜，「不替用户确认任何事」不变。
- **怎么算改好**：提问的消息里，属于前两档的明显减少；每一份提问都带倾向和默认做法。

#### P0-4 实现者也带验证纪律

- **证据**：现象 6。
- **来源**：superpowers 的 `verification-before-completion`，以及评审者提示词里的「报告是不可信的声明」；OpenSpec 的「每个任务必须写明怎么验证」。
- **改法**：
  - `roles.toml`：implementer 和 fixer 的 skills 加上 `principle-prove-it-works` 和 `principle-test-behavior-not-implementation`。这两个现在只给了评审者。
  - `roles/implementer.md`、`roles/fixer.md`：`evidence` 只写实际跑过的命令和粘贴的输出；没跑的写进 `skipped` 并说明原因；提交前核对 `git status`，只含本任务的改动。
- **怎么算改好**：评审发现「自述与实际不符」的次数为 0。

### 4.2 第二批

流程有变化。

#### P1-1 提案成为正式阶段

- **证据**：现象 5；首轮 19 个 major 和 blocker 里 3 个是意图和规格不一致。
- **来源**：OpenSpec 的提案到应用；superpowers 先有计划再实现；Matt 先 spec 后 ticket。
- **改法**：
  - `roles.toml` 新增 `proposer` 角色：只读，`worktree = "none"`，用 `sonnet` 加 `medium`。
  - 新守则 `roles/proposer.md`。产物是 `results/<任务>-proposer-<轮次>.md`，四块：范围（改之前、改之后、做错了用户各会看到什么）；行为规格，用 WHEN、THEN 的场景写，可以直接变成测试；设计决定，已定的和待定的分开，待定的每条带选项、后果、倾向；任务拆分，每项带验证方式。
  - SKILL.md 第 1 步：跨函数边界、需求没写清、或者涉及新界面的任务，先派 proposer。
  - SKILL.md 第 4 步：proposer 回报后，把待定项一次写进 `gates.md` 批量问用户；用户定了再起实现者，实现者 brief 的 CONTEXT 指向已批的提案文件。
  - `units.tsv` 的状态加 `proposal` 和 `proposed`。
- **怎么算改好**：实现阶段首轮评审里「意图和规格不一致」类的 major 不超过 1 个；实现阶段的提问减少；AAA-12522 这类票从起到 verified 的时间缩短。

#### P1-2 记账交给 orch

- **证据**：现象 7。
- **来源**：pstack 的 `orch` 只管记账，一条命令进、一行出；Orca 的 `worker_done` 把结论写进任务，回执带下一步命令。
- **改法**：
  - `orch done <run> <task> <role>`：读最新一轮的结果文件；核对 `head_sha` 在分支上存在；列出基准以来的提交和改动的文件；看 worktree 干不干净；输出事实；推进 `units.tsv` 的状态。
  - `orch ledger <run> <task> <verdict>`：写 `ledger.tsv` 一行，带 head SHA。
  - `orch status <run>`：从 `units.tsv` 和 `ledger.tsv` 重新生成 `status.md`，并输出三行：各状态的计数、变化、待拍板。
  - orch 的每个输出都带 `next`，写下一步该敲的命令。
  - 写账本加文件锁。
- **怎么算改好**：一轮跑完 `status.md` 存在，并且和 `units.tsv` 一致；协调者不再直接编辑 `units.tsv` 和 `ledger.tsv`。

#### P1-3 复审只审增量

- **证据**：第二轮的评审 brief 都是协调者手写「上轮 head 是什么、本轮 head 是什么」；评审者每次重读整条分支的 diff。
- **来源**：superpowers 的复审只核对上一轮的发现是否解决、修复有没有带来新问题；它的评审包是从基准到当前提交。
- **改法**：`orch spawn ... reviewer --since <上轮已评的 sha>`。不传的话，orch 从 `ledger.tsv` 取上一轮评审的 SHA。orch 在消息里写明「上轮评到哪里、本轮新增哪些提交、上一轮的发现见哪个文件」。`roles/reviewer.md` 加一段复审模式。
- **怎么算改好**：第二轮起，评审重复报告已修问题的次数为 0；第二轮起的评审耗时下降。

#### P1-4 机器忙的时候不降级验证

- **证据**：现象 4。
- **来源**：pstack 的「信产物，不信自述」；它的自动落地流程要求在该 SHA 上重跑门禁。
- **改法**：SKILL.md 和 `standing.md` 的模板里写明：编译很重的仓库把 `max_parallel` 调低，或者用 `--on` 把评审者起在另一台机器。`verifier-blocked` 的任务在资源空出来之后必须重评，这一条 `store.md` 已有，重点在执行。
- **怎么算改好**：一轮里 verifier-blocked 为 0，或者每一次都有后续的重评记录。

### 4.3 第三批

#### P2-1 修复循环有上限，有升级

- **证据**：AAA-12522 的同一个 worker 会话收到了 5 条追加消息；AAA-11892 的 3 轮修复都在同一个会话里。
- **来源**：superpowers 的 5 轮上限，前 3 轮原实现者，第 4、5 轮换更强的模型起新人，之后由协调者逐条裁定；pstack 的「不要连续 resume 同一个 brief」。
- **改法**：SKILL.md 第 4 步和 `failure.md`：同一个 worker 会话最多 2 轮修复，之后写合并后的新 brief 起新 worker，模型升一档；第 5 轮仍不过，协调者逐条裁定是修、搁置还是驳回，记进 `decisions.tsv`。

#### P2-2 落地连续进行，采用 patch-id 规则

- **证据**：现象 7 里的 `MERGE-*`、`GATE-FIX-*` 任务。
- **来源**：pstack 的「落地是连续的」和 patch-id 规则。
- **改法**：SKILL.md 第 5 步：`full` 模式下每个任务 verified 之后立刻落地。`landing.md`：rebase 之后比较 `git patch-id`，没变就保留评审结论，只重跑可合并性检查和 CI。现在是「有了新 SHA 就重新评审」。

#### P2-3 按任务临时升降档

- **证据**：两轮的任务差别很大，一边是文案和小修复，一边是跨平台的引擎改动。`octok-platform` 的 SDD 记录里用过 haiku 实现者，报告不可靠但代码可用。
- **来源**：superpowers 按任务类型分级；pstack 按难度给代码任务分档。
- **改法**：`orch spawn --model <别名> --effort <档>` 覆盖这一次；`prepare` 里校验 effort。便宜的 worker 要配 P1-2 的 `orch done`，以产物为准，不以报告为准。

### 4.4 实施顺序和依赖

1. P0-1、P0-3、P0-4：各改各的，互不依赖。
2. P0-2：先于 P1-1。提案阶段会给同一个任务加轮次，文件名和 attempts 的语义要先理顺。
3. P1-1：依赖 P0-2。
4. P1-2：不依赖别的；P1-3 的默认 `--since` 要读它写的 `ledger.tsv`。
5. P1-3：在 P1-2 之后。P1-4：只改文档。
6. P2-1 到 P2-3。

### 4.5 下一轮编排对照的指标

| 指标 | 现在的基线 |
|---|---|
| 每张票的评审轮次 | 小修复 1.0，功能 2.2 |
| 只因为 minor 而起的评审轮数 | 功能类至少 2（AAA-11892） |
| 首轮 major 和 blocker 里的意图不一致、自述不实 | 19 个里 3 个和 2 个 |
| verifier-blocked | 功能类 4 次 |
| 实现阶段的提问和卡住 | 3 天约 15 条 |
| 同一任务的结果文件是否都还在 | 否 |
| `attempts` 是否等于失败重试次数 | 否（AAA-12336 是 3） |
| `status.md` 是否生成 | 否 |

## 5. 不采纳的做法

| 做法 | 出处 | 不采纳的原因 |
|---|---|---|
| 邮箱模型和幂等请求号 | Orca | 解决的是多机、多会话、消息可能丢的问题。单机加 hc 的通知已经够用，现有协议里的「不重发，先读屏幕」覆盖了主要风险。多机用起来之后再评估 |
| 会话启动的 hook | superpowers | 它只是在会话开始时把入口 skill 注入上下文。本仓库的 worker 靠首条消息带守则，效果相同 |
| 子协调者 | pstack | 为几十上百个任务设计，而且它自己也说每个嵌套层都要重付一遍了解情况的成本。本仓库一轮是 5 到 30 个任务 |
| 评审者换一个模型家族 | pstack | 想法是对的，但需要第二个模型家族。opencode 那条路目前因为粘贴问题在 `roles.toml` 里是注释掉的，等可用之后再做。`arena` 和 `interrogate` 的多模型评审同理 |
| 规格里不写文件路径 | Matt | 适合长期维护的规格文档。本仓库的 brief 是一次性的，带路径更省 worker 的时间 |
| 不直接操作 worker 终端 | Orca | 在 hc 下处理「信任此目录」这类对话框只能靠 `hc keys`。保持「不替用户确认任何事」就够了 |
| 同批并行起多个 worker | Orca | 做法本身简单，但本仓库的 `orch spawn` 并发写 `run.json` 会互相覆盖，要先有 P1-2 的文件锁。另外没有量过串行起 worker 的耗时，收益未证实 |

## 附录 A：数据口径

- 两个 run 目录下的 `units.tsv`、`briefs/*.md`、`results/*-reviewer*.json`，在 2026-12-19 用同一个脚本统计。
- 评审轮次按结果文件数算。文件名是协调者临时起的，带 `-2`、`-3` 后缀的算同一张票的后续轮次。
- blocker、major、minor 的数量取自结果文件的 `findings`。「意图不一致」「自述不实」「代码正确性」的分类是人工读 8 份首轮评审的发现摘要得出的。
- tui-batch 在快照时没有跑完，`units.tsv` 里是 13 个任务，但账本里有 10 张票的评审记录，两者不是一一对应：`MERGE-*`、`GATE-FIX-*` 没有评审，有的票用临时任务号评了第二轮。
- worker 消息的分类来自 Claude Code 的会话记录，统计范围是 2026-12-07 之前的三天，按消息开头的词归类，是近似值。
- 时间线取自账本文件的修改时间。
- 外部项目的事实来自各仓库在表 1 所列提交下的文件，路径写在各节的开头。临时克隆在 `/tmp/orch-refs.*`，会消失，需要时重新浅克隆。

## 附录 B：参考链接

- Orca：<https://github.com/stablyai/orca>
- pstack 所在的仓库：<https://github.com/cursor/plugins>
- pstack 的 Claude Code 移植：<https://github.com/michael-denyer/pstack-claude>
- Matt Pocock 的 skills：<https://github.com/mattpocock/skills>
- superpowers：<https://github.com/obra/superpowers>
- OpenSpec：<https://github.com/Fission-AI/OpenSpec>
