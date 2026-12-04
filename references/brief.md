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
FORBIDDEN   本任务特有的禁止事项（通用禁令已在模板里）
SKILLS      开工前要完整读的 SKILL.md 绝对路径，一行一个
REPORT      结果文件路径：<repo>/.orch/<run>/results/<task>.json；协调者地址：<$HC_TERMINAL_ID>
STANDING    standing.md 全文
```

- **哪一栏填不出来，就不准起这个 worker**：说明这件活还没想清楚，先补清楚或拆小。
- 按任务大小调整：一条命令的小活，压成一段话即可，但 GOAL、SCOPE、VERIFY、REPORT 不能少。
- brief 存到 `.orch/<run>/briefs/<task>-<attempt>.md`，`units.tsv` 记它的路径。
- 重试不在旧 brief 上打补丁：写一份合并了新信息的新 brief，起新 worker。

## 评审 brief

reviewer 的 SCOPE 是一个 detached worktree，检出在被评审分支的 head SHA 上（`git worktree add --detach <dir> <sha>`），改了也不影响原分支。
CONTEXT 写清：被评审的分支和 SHA、原任务的 brief 路径、实现者的结果文件路径。

## standing.md（常驻指令）

编号清单，一行一条约束：落地方式、谁能合并、禁止的路径、验证门槛、升级规则……
每次起 worker、每次给 worker 发追加消息都附全文。
发现自己第二次说同一句话时，先把它追加进 standing.md 再行动。
要全局暂停时，在最上面加一行 `STOP: <原因>`（见 failure.md）。
