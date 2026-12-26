# 01: 自己建 worktree 的项目用不了 `orch check`

Status: needs-triage
Blocked by: None

- 现象：`.orch.toml` 里把实现者设成 `worktree = "none"`（项目要求用自己的命令建目录）时，发给 worker 的话里没有 `orch check`，手动运行也被拒绝。评审者照旧在同一个提交上再跑一遍。
- 原因：`checkable` 只认 `mode === "branch"`。`none` 时账本记的 `worktree` 是仓库根目录，不是 worker 真正干活的地方，所以当时没有放开。
- 建议的改法：`none` 时用 worker 运行命令时所在的 worktree。检查记录认的是提交号，不是目录，所以只要是同一个仓库的 worktree、没有没提交的改动就行。仓库根目录和别的仓库要拒绝；只读角色也是 `none`，要排除（看 `w.snapshot`）。
- 只加一个目录地址的配置不够：`[defaults] worktree_dir` 已经是这样的模板，但目录是 worker 自己起名建的，和任务 id 常常对不上，一个任务也可能换过目录。
- 可以再往前一步（没验证）：加一项配置写项目自己建 worktree 的命令，由 `orch spawn` 去运行，角色就能用 `branch`，评审共用目录、接在前面任务的代码上也一起能用。要先解决：那条命令只能从远端分支开始时，前面任务的提交怎么接进来；任务 id 不符合它的命名规则怎么办。
- 位置：`src/checks.ts` `checkable`，`src/cmd-check.ts` `cmdCheck`，`src/message.ts` `checkNote`
- 验证：按建议的改法在临时副本里改过，相关的 19 条测试通过，没有跑全量。
