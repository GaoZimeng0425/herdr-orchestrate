# 落地与清理

## stack（plan 级别；auto 级别的默认）

- 每个 verified 任务的分支原样保留，不合并。
- 有依赖的任务：下游分支基于上游分支创建，交付时按依赖顺序列出。
- 交付清单：每个分支、head SHA、ledger 里的结论、证据路径。用户自己检查和合并。

## full（bypass 级别；auto 级别下用户明确授权时）

- 只合并 ledger 里结论有效的分支：最近一条是 `pass` 或 `accepted`，head SHA 和它记录的一致。合并后 `orch mark <run> <task> landed`。
- 合并前把分支 rebase 到最新主线，有了新 SHA 就重新评审。rebase 有冲突时，派原 implementer 解决，不自己改。
- 一次合一个，每合一个重新确认下一个的状态。
- 合并失败或状态看不清就停下报告，不硬来。

## 清理

`orch clean <run>`（可先加 `--dry-run` 看会做什么）：

- 关掉本次编排起的所有 worker 终端。
- worktree 干净的删掉，分支保留，提交不会丢。
- 有未提交改动的（包括未跟踪文件，比如测试生成的 `__pycache__`）不删，列在 `kept` 里并退出码 1：把改动内容拿去**问用户**，用户定了再处理。
