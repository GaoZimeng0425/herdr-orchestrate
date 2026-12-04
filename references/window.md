# 起 worker 与窗口命名

## 找到自己的空间

`echo $HC_TERMINAL_ID` 得到自己的终端地址，在 `herdr-app ls` 的输出里找包含它的空间，记下空间 id。不按 folder 猜空间。

## 起 worker

```sh
git worktree add <worktree_dir> -b <branch>
hc run --bg --json --name orch-<run>-<task>-<role> --cwd <worktree_dir> \
  --label herdr.space=<空间 id> --label orch.run=<run> --label orch.task=<task> --label orch.role=<role> \
  <模板名> "$(cat .orch/<run>/briefs/<task>-<attempt>.md)"
```

- hc 终端名只能用 `a-z 0-9 - _`，最长 32 字符；它显示在 Herdr 的 Agents 侧栏里，挂在你下面。
- 启动返回的 JSON 里 `address` 就是 worker 地址，记进 `units.tsv`。
- 检查 `first_message.sent`。为 false 时任务**没送到**，模板守则也没送到：
  1. `hc read <t>` 看屏幕。一个仓库第一次开 worktree 时，Claude 会弹「信任此目录及其仓库」对话框；确认对话框里的仓库路径就是你在编排的仓库，再 `hc keys <t> down enter`。同一仓库之后的 worktree 不会再弹。其他对话框按 failure.md 处理。
  2. `hc wait <t> --timeout 30` 等它就绪。
  3. 补发**模板正文 + brief**（模板正文 = `<R>/templates/<模板名>.md` 去掉 frontmatter），一次 `hc send` 发完。只发 brief 会丢掉守则。
- 同一任务的后续角色（reviewer、重做的 worker）放进同一个 tab：把 `--label herdr.space=...` 换成 `--label herdr.space=<空间 id> --label herdr.tab=<tab id>`，它会在右侧分屏。
- 不加 `--outlive-parent`：协调者不在了，没人收结果。

## 命名

带 label 自动建出来的 tab 没有名字。起完立刻改名，tab 和 pane 的 id 用终端地址拼出来：

```sh
herdr-app do tab.rename  --id adopt:tb:<worker 地址> --name "<任务号> <短名> · <阶段>"
herdr-app do pane.rename --pane adopt:p:<worker 地址> --name "<阶段>"
```

拼出来的 id 用不了时，到 `herdr-app ls` 里按终端地址查真实 id。

- tab 名 = 任务 + 阶段：`A 登录接口 · 实现` → `· 评审` → `· 修复 #1` → `A 登录接口 ✓`；熔断时改成 `A 登录接口 ✗`。
- pane 名 = 角色：`实现` / `评审` / `修复 #2`。
- 运行状态（working / blocked / done）由 Herdr 的状态点表示，名字里不写。
- 完成的 tab 改名后 `herdr-app do tab.settle --id <tab id>` 收起；里面的 agent 需要人时它会自己冒出来。
- tab 顺序按依赖排：`herdr-app do tab.move --id <tab id> --index <n>`。还没开工的任务不建 tab。
- 只有协调者改名；不切换用户正在看的 tab；新建 tab 不抢焦点。
