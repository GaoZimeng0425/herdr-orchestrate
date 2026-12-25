# worker 是 hc 起的独立终端，不是内置子 agent

每个 worker 是一个用 `hc` 起的真终端，在 Herdr 里有自己的 tab，跑哪个 agent 由 `roles.toml` 的 `command` 决定。这样用户在 Herdr 里看得到谁在做什么；worker 能停下来向协调者提问；每个角色可以换 agent、模型和 effort，也可以起在另一台机器上。

初版提交没写当时为什么这么选，上面这些好处取自后来的提交和 2026-12-19 的调研。

## Considered Options

- **Agent 工具起的子 agent**（本项目移植自 pstack 的 Orchestrate 剧本，它用这个）：不用管终端，但 worker 问不了问题，说明写得含糊就会安静地失败。

## Consequences

- 终端里的事要自己处理：第一次进目录的信任对话框会吞掉任务说明；消息靠粘贴送达，opencode 不提交粘贴的消息，所以评审角色暂时用不了它。
- 协调者必须跑在 hc 终端里。

出处：cb3300a、60ad72a、0d722b4、7dd271d；`docs/orchestrate-optimization-2026-12-19.md` 2.1。
