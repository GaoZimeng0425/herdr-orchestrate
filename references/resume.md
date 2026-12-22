# 中断与接续

## 中断

1. 在一个安全的点停下：手上这一步做完或撤回，不再起新 worker。
2. 在 `.orch/<run>/resume.md` 写接续说明：完成条件、进度（指向 units.tsv 和 ledger.tsv）、在跑的 worker 和它们的 hc 地址、下一步、坑。
3. 在跑的 worker 会随协调者退出而结束（没加 `--outlive-parent`）。它们没提交的工作就丢了，所以中断前先用 `orch tell` 让它们提交 `wip:` commit 并写结果文件，等它们回报。

## 接续

1. 读 `.orch/<run>/resume.md`、`standing.md`、`plan.toml`、`units.tsv`、`ledger.tsv`。账本是权威，不从头重新推导。
2. `run.json` 记着每个 worker 的地址和 worktree。用 `hc ls` 按 `orch.run=<run>` 标签确认哪些还活着；死掉的按分支和 worktree 认领工作，不按旧地址。
3. 对照 git（`git log`、分支的 head SHA）核对账本；SHA 变了的 verified 结论作废。
4. 从第 4 步「滚动推进」继续。
