# 06: `orch check` 还在跑，评审就在同一个目录里起来了

Status: needs-triage
Blocked by: None

- 现象：`orch check` 被杀以后，worker 不等结果就交了，`orch wait` 会在同一个目录里起评审，而 verify 还在跑。两边的命令会互相干扰，verify 放的临时文件也可能让评审的结论作废。
- 原因：`mustNotDisturb`、`sharedDir` 只看有没有人在评审、实现者停没停手，不看有没有 `orch check` 在跑。修 02 之前就这样，不是新带来的。
- 建议的改法：账本里现在有 `checking`，起评审之前看一眼：还在跑就等它完，或者停掉它。
- 位置：`src/shared-dir.ts`，`src/auto-review.ts`
- 验证：修 01、02 时的独立评审报的，新旧两版都复现过。
