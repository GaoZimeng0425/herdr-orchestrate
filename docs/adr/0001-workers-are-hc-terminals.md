# worker 是 hc 起的独立终端，不是内置子 agent

每个 worker 是一个用 `hc` 起的真终端，在 Herdr 里有自己的 tab。选它是为了两件事：换别家的 agent 只要改 `roles.toml` 里的 `command`；worker 可以起在用户的另一台机器上。用户在 Herdr 里也看得到谁在做什么。

初版提交没写原因，上面是用户 2026-12-25 确认的。

## Considered Options

- **Agent 工具起的子 agent**（本项目移植自 pstack 的 Orchestrate 剧本，它用这个）：不用管终端，但换不了别家的 agent，也起不到用户的另一台机器上。原来还有一条理由是「worker 问不了问题」，现在子 agent 也能和主会话来回发消息，这条不再成立。

## Consequences

- 终端里的事要自己处理：第一次进目录的信任对话框会吞掉任务说明；消息靠粘贴送达，换一家 agent 要先试它收不收得到。这些由 `orch` 发现、协调者处理，用户不用管。
- 协调者必须跑在 hc 终端里。

出处：cb3300a、60ad72a、0d722b4、7dd271d；`docs/orchestrate-optimization-2026-12-19.md` 2.1。
