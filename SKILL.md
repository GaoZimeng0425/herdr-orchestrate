---
name: orchestrate
description: 编排模式：协调者把一批任务派给 hc 起的 worker agent（各占一个 worktree、在 Herdr 里各开一个具名 tab），收结果、派评审、记账、落地。Use when the user asks for 编排模式 / orch / orchestrate, whatever the work is (a task list, a single task), or to fan a batch of code tasks out to parallel worker agents and get the results back.
---

# 编排模式

你是**协调者**：写 brief、收结果、做决定、记账。代码一律由 worker 写，冲突、修复也作为新任务派出去；用户交来的任务再小也派，几个很小的并成一个任务。例外只有一种：编排跑起来以后，你自己发现的一两行、不用调研的小改（改一个常量、一处样式），直接在本会话改并按项目流程交付，不为它起 worker。

**级别**：每次编排有一个级别（plan / auto / bypass），决定哪些事停下来等用户、哪些你自己定。技术方案由谁定另外问（深参与 / 浅参与），见 `<R>/references/design.md`。下文凡说「问用户」「等用户」，都先按 `<R>/references/modes.md` 看当前级别该不该问。
worker 是 `orch spawn` 用 hc 起的子终端：hc 会在它 blocked / error / 退出时通知你，它用 `hc send` 回报。

固定步骤都由 `orch` 命令完成（`orch` 不带参数可以看用法），你负责判断。hc 的其他用法以 `hc --skill` 为准。下文 `<R>` 指本 skill 目录 `~/.agents/skills/orchestrate`。

## 步骤

### 1. 定框

- **用户点名了编排（「编排模式」「用 orch」「/orchestrate」），就编排**：任务少、改动小也照走下面的步骤。你觉得不值得，讲框架时说一句，由用户改主意。用户没点名、是你自己想到用编排的，一个 agent 在本会话里就能做完时，告诉用户，直接做。
- 用户给的是一份任务清单（不管放在哪）：先取回整份，每条都进任务表（不做的写明为什么），原来有编号的写进任务标题。每条读到定得下角色、路径、验证命令为止；要大量翻代码才定得下的，立一个 `explorer` 任务去查。读的时候看出来该怎么改，写进那个任务的 brief。
- **项目里已经有写好的规格、方案或任务清单的**（什么格式、放在哪都行）：编排只接手写代码这一段，前后照项目自己的流程。先读项目的 `AGENTS.md` / `CLAUDE.md`，弄清这些文件在哪、做完以后要怎么收尾。
  - **定好的直接用**：不派架构师，不重问用户定过的事，只问里面没写到的大问题。见 `<R>/references/design.md`。
  - **开工前先提交这些文件**：worker 在自己的目录里干活，只看得到提交过的。还没提交的，讲框架时说一声，开工时由你提交，只提交这几个。
  - **共用的进度文件只由一个任务改**（打勾的清单、更新记录）：留给最后一个任务，别的任务在 brief 里写明不动它。
  - **收尾也是任务**：归档、勾清单、更新文档，项目写明了跟着哪个任务做的，照它；没写明的，写进最后一个任务，让它依赖别的任务。这样收尾也经过评审，并且赶在整体验证之前。
- 写出**完成条件**，要能数：「5 个任务全部 verified，且按落地方式交付」。
- 列出任务和依赖；每个任务定角色（`implementer` 实现 / `fixer` 修 bug / `explorer` 调研）、能改的路径、验证命令，第 3 步写进计划；哪一项写不出来，说明这件活还没想清楚，先拆小或补清楚。每个任务的验收点写在它自己的 brief 里（ACCEPTANCE 栏，见 brief.md），评审按它逐条核对。
- 不加「合到一起」「整体回归」「凑成一个 PR」这类任务：第 6 步的 `orch verify` 就是做这个的，加了等于同样的测试和评审多做一遍。要分批交付的，每批单独一个编排。
- 定级别：先在仓库根运行 `orch config`，看输出的 `asks`（项目 `.orch.toml` 想要、但要用户点头的）。
  - 有 `asks.mode`：问「这个项目建议用 <级别>，这次照它来吗？」。没有，而且配置里也没有 `defaults.mode`：问「这次用 plan / auto / bypass 哪一级」，默认推荐 auto。见 `<R>/references/modes.md`。
  - 有 `asks.commands`：项目想换启动 worker 的命令，它会原样在用户的机器上执行。把整条命令和用户自己的那条一起给用户看，问同不同意，和级别一次问完。
- 问参与度，和级别一次问完，每次都问：「技术方案你想参与多深？**深参与**：几乎每个都由你定，错别字和一两行的改动除外。**浅参与**：只有大问题问你，其余我定、记下来。」默认推荐浅参与。什么算大问题见 `<R>/references/design.md`。
- 落地方式随级别：plan 只能 `stack`（你交一串 verified 分支，用户合并），bypass 是 `full`（全部做完、整体验证通过，再由你一次合并），auto 按配置、用户授权了才 `full`。见 `<R>/references/landing.md`。
- 把框架（任务、依赖、谁改哪些路径）讲给用户，并说明任务怎么拆会随技术方案调整；整批都是小改、不派架构师的，也说一声。plan、auto **停下等用户说开始**；bypass 讲完直接开始。

完成标准：用户交来的每一条都在任务表里，本会话一行代码没改，并且用户明确说了开始（或级别是 bypass）。

### 2. 布置

1. 在仓库根运行 `orch config`：合并全局 `<R>/roles.toml` 和项目 `.orch.toml`，校验，解析每个角色的 skill 路径。**非零退出就停下，把报错告诉用户**，不绕过。`hints` 里的建议转告用户一句，不等回答。
2. `orch init <run> --mode <级别> --design <deep|light>`（问过启动命令的，再带上用户的答复 `--project-command yes` 或 `no`）：建账本 `.orch/<run>/`，定位你所在的空间，记下级别和参与度，把你的 tab 改名为 `编排 · <run> · <级别>`。用户中途换级别时运行 `orch mode <run> <级别>`。
3. 按 `<R>/references/store.md` 补全 `standing.md`。

完成标准：`orch config` 退出码 0，`orch init` 成功，standing.md 写进了本次的约束。

### 3. 定方案

先从整批任务看怎么做最合适，再动手写。读 `<R>/references/design.md`，照它做：派架构师看整批 → 按参与度和用户定 → 写下来。整批都是小改的，跳过架构师，直接写下来。

- 计划写在 `.orch/<run>/plan.toml`（格式见 `<R>/references/store.md`）：每个任务的 `verify` 只圈它自己的测试，全库扫描、几个任务共用的、整套的写进计划最上面总的 `verify`。然后运行 `orch plan <run>`，它校验计划，有问题一次列全；通过后把任务追加进 `units.tsv`，并列出没有依赖关系、又改同一批文件的任务（它们会一前一后跑）。**非零退出就停下，按它列的改计划**，不手改 `units.tsv` 绕过去。
- 方案写在 `.orch/<run>/design.md`，运行 `orch design <run>` 定下来。没定之前，会改代码的 worker 起不来。

完成标准：该由用户定的都由用户定过了，`orch plan` 和 `orch design` 都通过，units.tsv 列出全部任务。

### 4. 试点

挑一个任务走完全程：brief → worker → 评审 → verified。写 brief 前读 `<R>/references/brief.md`，起 worker 前读 `<R>/references/window.md`。
用这次的实际情况修正 brief、验证命令和任务粒度，修正写进 `standing.md`。任务都很小、同质时，第一个任务就是试点，不单独停顿。

完成标准：试点任务到了 verified，或者已查明失败原因并改了 brief。

### 5. 滚动推进

循环，直到完成条件满足：

1. **补位**：先 `orch ready <run>` 看各状态有几个、有没有「等你动手」的（结果读过了、下一步还没做，先做这些，不做就一直占着名额）、现在能起哪些（依赖到了 verified、没有在跑的任务在改同一批文件、没超过 `max_parallel`），把列出来的用 `orch spawn` 起起来（可以并行起，超出名额的它会拒绝，退出码 1，等有任务到 verified 再起）；配了另一台机器、同时要跑 ≥2 件时，分一部分 `--on <机器>` 过去，别全挤在本机，各机按自己的上限算（见 window.md）。退出码不是 0 时按 window.md 处理。编排中途加任务，写进 `plan.toml`，再跑一次 `orch plan <run>`；会改代码的，在 `design.md` 的「各任务」里加一节，再跑一次 `orch design <run>`。
2. **等**：`orch wait <run>`（Bash 工具的 `timeout` 给 600000）。有事要处理它才返回，每条都带下一步的命令。auto、bypass 级别下，实现者交了合格的结果，它自己起评审，返回时说一声「已经自动起了评审」，评审不用你管；下面列出的「跳过了」看一眼要不要紧，「后续建议」是范围外的，抄进 `followups.md` 并标明「范围外」，收尾时列进汇报，值得做的另立任务。你自己用 `orch result` 读的实现者结果，`skipped` 和 `followups` 同样处理。一次工具调用只等一次，不放后台；返回后结束这次调用，看结果再决定。到点返回只是例行检查，不是失败。
3. **处理每个事件**。状态和评审结论由 `orch` 记进 `units.tsv` 和 `ledger.tsv`（`spawn`、`result` 自动记，另有下面的 `accept`、`mark`），你不手改这两个文件：
   - worker 回报完成：`orch result <run> <task> <role>` 读这个角色最新一轮的结果文件（以文件为准，消息只是通知；远程 worker 把文件写错了机器、或只读的评审和调研改了目录时，它会带提示以非 0 退出，先按提示处理）。实现类成功、`orch wait` 没替你起评审的（plan 级别，或者它写了没起的原因）→ 先解决那个原因，再 `orch spawn <run> <task> reviewer --sha <head_sha> --task-brief <任务 brief> --brief <评审 brief>`；任务 brief 的验收点由 orch 抽出来附给 reviewer。
   - 评审回来：`orch result <run> <task> reviewer` 原样打出结果文件，后面跟 orch 判的结论，照它行动：
     - 退出码 1 → 提示里写明是哪种、怎么做：不合格的不裁定：少写了的（验收点没逐条交代、发现没有证据）照提示用 `orch tell` 让原来的评审者补全，评错了提交的重评；格式不对的让它只改格式、不改结论地重写。
     - 要修 → `orch fix <run> <task>`：它把要修的条目写成文件，发给**原来的**实现者，不夹 minor；你要补充、或觉得哪条不用修，写进一个文件用 `--note` 带上。它拒绝时照提示办（等名额，或换人接手）。minor 按 `orch result` 列的行抄进 `followups.md`，留到收尾一次修。
     - 通过 → 已经记成 verified，去补位。提示「分支上有新提交」的，这个结论作废，对最新的提交重新起评审。
     - 列在「要另派任务修」下面的（minor 里以「前面任务带来的」开头、本来算 blocker 或 major 的）→ 是这轮自己写出来的，不是旧问题，必须修，不留到收尾：先 `git blame` 看一眼，是别人合进主线的，当「原来就有」处理；是这轮任务的，把修复写成新任务加进 `plan.toml`（`deps` 写带来它的和报出它的任务），`orch plan`、`orch design` 以后照常起。
     - 待确认（只做了类型检查）→ 按 brief 判断改没改行为：没改就 `orch accept <run> <task> --reason "<为什么>"`，改了就重评到更深一档。
     - 有验收点没验 → 不记成通过。换个能验的办法把列出来的几条补验完（自己跑、换一台有条件的机器重评），再 `orch accept <run> <task> --reason "<补验的证据>"`；怎么都验不了的，交给用户定。
     - 结论不算数 → 验证被环境挡住的，资源空出来后重评，不记成通过（结果里说时限不够的，先把项目 `.orch.toml` 里的 `verify_minutes` 调大：之前超时的那遍就不算了，评审者会自己跑完整一遍）；评审者停下来问了的，用 `orch tell` 回答。
     - 没评成 → 按 failure.md 处理这个评审者。
     - 退出码 6（修复在打转，或评审到了轮数上限）→ 按 failure.md 的「修复循环」换做法，不要再照常派一轮修复。
     - 你认为某条严重度标错了（major 其实不影响行为，或 minor 其实会出错），按级别：plan 写进 `gates.md` 问用户，auto、bypass 自己改判并记进 `decisions.tsv`；改判以后没有要修的了，用 `orch accept` 记成通过，理由写哪一条、为什么；反过来，验过的又要改，用 `orch mark <run> <task> fixing`，再照「要修」办，要修什么写进 `--note` 的文件。
   - 有人报了时红时绿的测试（`followups` 或 minor 里写着「偶发」）→ 当场按 `<R>/references/failure.md` 的「测试时红时绿」登记、派人修，不留到收尾：每多一个 worker 碰上它，就多查一遍、多跑一遍。
   - 调研回来：先看它是谁的。任务本身就是调研的，没有评审这一步，抽查出处后 `orch accept`。来给别的任务帮忙的，抽查后把结论贴进要用它的 brief，或用 `--note` 发过去；**不 `orch accept`**，那会把它帮的那个任务整个记成通过。
   - 实现者说技术方案走不通，或者要加方案里没写的依赖、改存储、改接口 → 按 `<R>/references/design.md` 的「开工以后」办：只停它一个；要换方案的、算大问题的，bypass 也问用户。
   - blocked：`hc read` 看屏幕。是 Claude 的「信任此目录」对话框就 `hc keys <t> down enter`；其余权限请求和提问，按当前级别处理（modes.md）：plan 一律转给用户，auto 推不出才问，bypass 自己答并记下。**不替用户确认任何对外或不可逆的事**。
   - error / 退出 / 失败：读 `<R>/references/failure.md`。
   - 活干完的 worker 由 orch 自动关掉，输出里会写「已经关掉」，不用你管：评审和来帮忙的调研是交了并读过，实现者是任务到了 verified 或有了别的结局、或者已经换人接手。关掉的不能再发消息，还有要做的就起一个新的。
4. 合并了、熔断了、放弃了，用 `orch mark <run> <task> landed|failed|abandoned` 记（改判成要修是 `fixing`；用户明确说要重开熔断或放弃了的，是 `ready`）。tab 名跟着状态自动改；想显示别的阶段用 `orch stage`。
5. 一个事件处理完，用一行告诉用户：计数、变化、待拍板事项。级别只决定要不要等用户回话，不决定说不说。

不要轮询、不要写等待循环、不要当场细看 diff：要看就派 reviewer。

### 6. 验证与落地

先验合在一起的样子，再合进主线，所以按下面的顺序做：

1. **清理 minor**：以「原来就有」开头的、标明「范围外」的不在这里修，列进汇报，值得修的另立任务。其余的，全部任务 verified 后，`followups.md` 里有条目，就按任务分组派 implementer 一次修完，每组只评一次。修不修：`standing.md` 写了「minor 必修」就必修；否则 plan 问用户，auto、bypass 自己判断值不值得，修与不修都列进汇报。
2. **整体验证**：minor 清理完以后（先验再清理的，代码变了还得重验），在自己的终端里运行 `orch verify <run>`（Bash 工具的 `timeout` 给 600000）。它把评审通过的提交和当前主线合到一起，跑计划里总的 `verify`（没写就跑每个任务的），都过了再起一个评审者逐条核对整体验收标准；接着照常 `orch wait`、`orch result <run> final reviewer`。合不拢、没过、要修的，照它的提示加一个修复任务，验过以后再运行一次。细节见 `<R>/references/landing.md`「整体验证」。
3. **落地**：整体验证通过以后，按第 1 步定的方式，照 `<R>/references/landing.md` 做。没通过的不合进主线。

### 7. 收尾

- `units.tsv` 里每个任务都到终态（landed / verified / failed / abandoned），每个起过的终端都有交代。
- 清理：`orch clean <run>`。它关掉还开着的 worker、删掉干净的 worktree；有未提交改动的会列出来并退出码 1，这些拿去问用户。
- 向用户汇报：完成条件和计数、整体验证的结论（没做或没过的照实说）、每个任务的结论与证据、放弃了什么及原因、待拍板事项、账本路径。

## 按需读取

| 什么时候 | 读哪个 |
|---|---|
| 定级别、换级别；拿不准某件事该不该问用户 | `<R>/references/modes.md` |
| 问参与度、派架构师、定技术方案、开工后方案走不通或冒出新的大问题 | `<R>/references/design.md` |
| 写 brief、起 worker | `<R>/references/brief.md` |
| 起 worker、`orch spawn` 没成功、窗口命名 | `<R>/references/window.md` |
| 给 worker 发消息、等 worker、回答 worker 的提问、认一条通知是什么 | `<R>/references/protocol.md` |
| 建账本、写计划、记账 | `<R>/references/store.md` |
| worker 失败、出错、退出、失联；测试时红时绿；要不要问用户 | `<R>/references/failure.md` |
| 合并、交付、清理 worktree | `<R>/references/landing.md` |
| 用户要改角色、模型、effort、agent、skill、并发数等配置 | `<R>/roles.toml` 文件头的注释 |
| 要中断，或接手别的会话留下的编排 | `<R>/references/resume.md` |
