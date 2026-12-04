# 落地与清理

## stack（默认）

- 每个 verified 任务的分支原样保留，不合并。
- 有依赖的任务：下游分支基于上游分支创建，交付时按依赖顺序列出。
- 交付清单：每个分支、head SHA、ledger 里的结论、证据路径。用户自己检查和合并。

## full（用户明确授权合并）

- 只合并 ledger 里结论有效的分支：head SHA 和结论记录的一致。
- 合并前把分支 rebase 到最新主线，有了新 SHA 就重新评审。rebase 有冲突时，派原 implementer 解决，不自己改。
- 一次合一个，每合一个重新确认下一个的状态。
- 合并失败或状态看不清就停下报告，不硬来。

## 清理 worktree

收尾时对每个编排建的 worktree：

1. `git -C <worktree> status --porcelain` 有输出 = 有未提交改动：**停下问用户**，展示改了什么。
2. 确认没有别的终端在用它：`hc ls` 里看有没有 cwd 在这个目录的、不是你起的终端。
3. 干净且没人用：`git worktree remove <worktree>`。分支保留，提交不会丢。
4. 最后 `git worktree prune`。

评审用的 detached worktree 没有分支，确认干净后直接删。
