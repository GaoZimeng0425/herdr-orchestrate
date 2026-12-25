# 只有一个协调者，worker 不再往下派活

所有 worker 都直接归协调者管，彼此不通话，也不能再起别的 agent。起 worker 时带上 `ORCH_WORKER=1`，worker 里运行 `orch` 会被拒绝，退出码 5；原来只在守则里写了一句，靠自觉。

## Considered Options

- **子协调者**（pstack 有）：为几十上百个任务设计，每多一层都要重新花一遍了解情况的成本。这里一轮是 5 到 30 个任务，不值得。

## Consequences

- 兄弟任务的结果要由协调者贴进 brief，worker 自己看不到。
- worker 要读的 pstack skill 里，要求起别的 agent 的地方得改写；更新上游版本时要重新检查。
- 唯一的例外是 `orch check`：实现者用它跑自己任务的验证，由 orch 记账。

出处：a19f686、401add3、4250ca2、9b4d79d；同一份调研第 5 节。
