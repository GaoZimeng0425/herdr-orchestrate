# 写 brief

worker 看不到你和用户的对话，brief 是它唯一的信息来源。brief 就是你的产品。

## 格式

```
GOAL        一句话目标，陌生人不看聊天记录也能执行
SCOPE       能改的路径；不能改的路径；专属 worktree 与分支
CONTEXT     相关文件、PR 的指针；依赖的上游任务结果原文贴进来（worker 看不到兄弟任务）
ACCEPTANCE  可检查的验收标准，一行一条
VERIFY      要跑的命令；已知的坑；非零退出算失败还是本身就是要交的结果
TIMEBOX     大致时限；到点交部分结果并停下
FORBIDDEN   本任务特有的禁止事项（通用禁令已在角色守则里）
```

SKILLS、结果文件位置、协调者地址、standing.md 全文由 `orch spawn` 自动附上，brief 里不写。本任务额外要读的 skill 用 `--skill <名>` 加。

- **哪一栏填不出来，就不准起这个 worker**：说明这件活还没想清楚，先补清楚或拆小。
- 按任务大小调整：一条命令的小活，压成一段话即可，但 GOAL、SCOPE、VERIFY、REPORT 不能少。
- brief 存到 `.orch/<run>/briefs/<task>-<attempt>.md`，`units.tsv` 记它的路径。
- 重试不在旧 brief 上打补丁：写一份合并了新信息的新 brief，起新 worker。
- SCOPE 和 `plan.toml` 里这个任务的 `files` 对齐，不比它宽：`orch` 按计划里的 `files` 判断哪些任务不能同时改，brief 里多写的路径它看不见。

## 评审 brief

reviewer 由 `orch spawn ... reviewer --sha <head_sha>` 起在一个 detached worktree 里，检出在被评审的 commit 上，改了也不影响原分支。
CONTEXT 写清：被评审的分支和 SHA、原任务的 brief 路径、实现者的结果文件路径。验收标准照 `plan.toml` 里这个任务的 `acceptance` 写。

## standing.md（常驻指令）

编号清单，一行一条约束：落地方式、谁能合并、禁止的路径、验证门槛、升级规则……
`orch spawn` 每次起 worker 都自动附全文；给在跑的 worker 发追加内容时，写在文件末尾（全文或路径），见 protocol.md。
发现自己第二次说同一句话时，先把它追加进 standing.md 再行动。
要全局暂停时，在最上面加一行 `STOP: <原因>`（见 failure.md）。
