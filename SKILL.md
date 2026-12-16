---
name: orchestrate
description: 编排模式：协调者把一批任务派给 hc 起的 worker agent（各占一个 worktree、在 Herdr 里各开一个具名 tab），收结果、派评审、记账、落地。Use when the user asks for 编排模式 / orchestrate, or to fan a batch of code tasks out to parallel worker agents and get the results back.
---

# 编排模式

你是**协调者**：写 brief、收结果、做决定、记账。代码一律由 worker 写，冲突、修复也作为新任务派出去。
worker 是 `orch spawn` 用 hc 起的子终端：hc 会在它 blocked / error / 退出时通知你，它用 `hc send` 回报。

固定步骤都由 `orch` 命令完成（`orch` 不带参数可以看用法），你负责判断。hc 的其他用法以 `hc --skill` 为准。下文 `<R>` 指本 skill 目录 `~/.agents/skills/orchestrate`。

## 步骤

### 1. 定框

- 写出**完成条件**，要能数：「5 个任务全部 verified，且按落地方式交付」。
- 列出任务和依赖；每个任务定角色（`implementer` 实现 / `fixer` 修 bug / `explorer` 调研）。
- 一个 agent 在本会话里就能做完的，**不编排**：告诉用户，直接做。
- 定落地方式：`stack`（默认，你交一串 verified 分支，用户合并）或 `full`（用户明确授权合并）。见 `<R>/references/landing.md`。
- 把框架讲给用户，**停下等用户说开始**。

完成标准：用户明确说了开始。

### 2. 布置

1. 在仓库根运行 `orch config`：合并全局 `<R>/roles.toml` 和项目 `.orch.toml`，校验，解析每个角色的 skill 路径。**非零退出就停下，把报错告诉用户**，不绕过。
2. `orch init <run>`：建账本 `.orch/<run>/`，定位你所在的空间，把你的 tab 改名为 `编排 · <run>`。
3. 按 `<R>/references/store.md` 补全 `standing.md` 和 `units.tsv`。

完成标准：`orch config` 退出码 0，`orch init` 成功，standing.md 写进了本次的约束，units.tsv 列出全部任务。

### 3. 试点

挑一个任务走完全程：brief → worker → 评审 → verified。写 brief 前读 `<R>/references/brief.md`，起 worker 前读 `<R>/references/window.md`。
用这次的实际情况修正 brief、验证命令和任务粒度，修正写进 `standing.md`。任务都很小、同质时，第一个任务就是试点，不单独停顿。

完成标准：试点任务在 `ledger.tsv` 里有一行 verified，或者已查明失败原因并改了 brief。

### 4. 滚动推进

循环，直到完成条件满足：

1. **补位**：把依赖已满足的任务用 `orch spawn` 起起来，在跑的 worker 总数不超过 `max_parallel`；配了另一台机器时可以 `--on <机器>` 分过去，各机按自己的上限算（见 window.md）。退出码不是 0 时按 window.md 处理。
2. **等**：`hc wait --children any --timeout 590`（Bash 工具的 `timeout` 给 600000）。一次工具调用只等一次，不放后台；返回后结束这次调用，看结果再决定。超时返回只是例行检查，不是失败。
3. **处理每个事件**，先记账再行动：
   - worker 回报完成：`orch result <run> <task> <role>` 读结果文件（以文件为准，消息只是通知；远程 worker 把文件写错了机器时它会指出来）。实现类成功 → `orch spawn <run> <task> reviewer --sha <head_sha> --brief ...`；评审通过 → `ledger.tsv` 记结论，`orch stage <run> <task> done`；评审有问题 → 把清单写成 fix 文件发给**原来的** implementer（格式见 protocol.md），`orch stage <run> <task> "修复 #n"`。
   - blocked：`hc read` 看屏幕。是 Claude 的「信任此目录」对话框就 `hc keys <t> down enter`；其余权限请求和提问，能从任务说明推出答案就回答，推不出就问用户。**不替用户确认任何事**。
   - error / 退出 / 失败：读 `<R>/references/failure.md`。
4. 状态变化时用 `orch stage` 改 tab 名；熔断用 `orch stage <run> <task> failed`。改名失败只记一笔，不影响推进。
5. 一个事件处理完，用一行告诉用户：计数、变化、待拍板事项。

不要轮询、不要写等待循环、不要当场细看 diff：要看就派 reviewer。

### 5. 落地

按第 1 步定的方式，读 `<R>/references/landing.md` 照做。

### 6. 收尾

- `units.tsv` 里每个任务都到终态（landed / verified / failed / abandoned），每个起过的终端都有交代。
- 在真实产物上核对完成条件（跑一遍测试、看分支），不靠 worker 的自述。
- 清理：`orch clean <run>`。它关掉本次起的 worker、删掉干净的 worktree；有未提交改动的会列出来并退出码 1，这些拿去问用户。
- 向用户汇报：完成条件和计数、每个任务的结论与证据、放弃了什么及原因、待拍板事项、账本路径。

## 按需读取

| 什么时候 | 读哪个 |
|---|---|
| 写 brief、起 worker | `<R>/references/brief.md` |
| 起 worker、`orch spawn` 没成功、窗口命名 | `<R>/references/window.md` |
| 给 worker 发消息、等 worker、回答 worker 的提问、认一条通知是什么 | `<R>/references/protocol.md` |
| 建账本、记账 | `<R>/references/store.md` |
| worker 失败、出错、退出、失联；要不要问用户 | `<R>/references/failure.md` |
| 合并、交付、清理 worktree | `<R>/references/landing.md` |
| 用户要改角色、模型、effort、agent、skill、并发数等配置 | `<R>/roles.toml` 文件头的注释 |
| 要中断，或接手别的会话留下的编排 | `<R>/references/resume.md` |
