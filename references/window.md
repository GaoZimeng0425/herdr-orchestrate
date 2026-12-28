# 起 worker 与窗口

## 起 worker

```sh
orch spawn <run> <task> <role> --brief .orch/<run>/briefs/<task>-<attempt>.md --title <任务短名> [--base <ref>] [--sha <sha>] [--task-brief <任务 brief>] [--skill <名>]... [--on <机器>] [--allow-overlap] [--retry] [--allow-uncommitted]
```

它按配置做完这些事：建 worktree（`branch` 角色在任务分支上；评审直接用实现者的目录，那个目录用不了时才按 `--sha` 单独检出；评审必须给 `--sha` 和 `--task-brief`）→ 用该角色的 `command` 起 hc 子终端，打上 `orch.*` 标签 → 第一次起这个任务时在你的空间新开 tab，之后同一任务的 worker 都进这个 tab 分屏 → 改好 tab 和 pane 名 → 等它就绪 → 把「守则 + skill 路径 + brief + 它要照做的那一节技术方案 + 结果文件位置 + standing.md」作为第一条消息发过去（评审的还带上任务 brief 里切出来的验收点）。

`--title` 只在第一次起这个任务时必填。worker 地址、worktree、tab 都记在 `.orch/<run>/run.json`，由 orch 维护，你只读。

`orch ready <run>` 列出现在能起哪些、哪些在等谁。它只读 `units.tsv` 的 state 和 `plan.toml`，不改任何东西；在跑的到了 `max_parallel`、依赖没到 verified、在跑的任务在改同一批文件，都写明原因。补位前先跑它。

## 分支从哪开始

第一次给一个任务建分支时，orch 按计划决定起点，不用你给 `--base`：

- 它依赖的任务（包括依赖的依赖）、和它改同一批文件又已经 verified 的任务，代码还没合并，就接在它们**评审通过的那个提交**后面。不止一个就先合起来。
- 其中有 landed 的，把仓库根当前的 HEAD 也算进来。合并在别处做的，先把主线拉下来；worker 起在另一台的，要拉的是那台的仓库。orch 看不出主线有没有拉到。
- 都没有，从仓库根当前的 HEAD 开始。

合并的提交说明由 `merge_message` 定（默认 `接上 {task}`）。提交钩子不认它的，会报没有冲突但没提交成：照钩子要求的格式在项目 `.orch.toml` 的 `[defaults]` 里改，再起一次。

合起来有冲突：退出码 1，不起 worker，分支和目录都撤掉。照报错带 `--base` 再起一次，brief 里写明先合并哪几个、怎么取舍。明写了 `--base` 就照你写的来，输出的 `missingUpstream` 列出这个起点没带上的任务，不为空就在 brief 里交代。

起点记在 `run.json`，起评审时附给评审者，让它只看这个任务自己的改动；分支后来 rebase 到更新的主线上了，就从新的主线算。一起附上的还有这轮开始时主线的提交，评审者靠它分清起点之前的问题是原来就有，还是前面的任务带来的。worker 没起成的，刚建的分支和目录一起撤掉。升级前的账本不这样做，照旧从 HEAD 或 `--base` 开始。

## 起在另一台机器

配了 `[machines.<名>]`（见 roles.toml 文件头）后，`--on <名>` 把 worker 起在那台：worktree、skill 路径都在那台解析，tab 开在那台的 Herdr 空间。

- 同一任务后续的评审、修复不写 `--on` 就跟着实现者的机器，分支在那台（升级前建的账本是跟着上一个 worker）。换机器要显式写 `--on`，并且那台得先拿到分支；从另一台换回本机写 `--on ""`。
- 每台在途的任务（running、review、fixing）不超过该机的 `max_parallel`，本机按 `defaults.max_parallel`，由 `orch spawn` 拦。数的是任务不是 worker：同一任务的评审、换人修复不另占名额；评审换到另一台，就两台各占一个：评完要修还得回实现者那台。任务从起到 verified 一直占着名额，等确认、等用户拍板的也占，所以先处理它们；`orch ready` 会列出来。名额或文件撞上时，后占上的等先占上的：验过又退回 `fixing` 的从退回那一刻重新排。
- 那台第一次打开这个仓库会弹「信任此目录」，处理方式同下面退出码 2。
- 机器失联时 `orch config` 会报出来；起之前先跑一次。

## 退出码

报错的第一行是 `orch <命令>: [CODE] 说明`。先看 `CODE`，它说是哪一种错；后面写着具体是哪个、下一步做什么，照着做。全表和每一种的意思在 `src/errors.ts`。`INTERNAL` 是 `orch` 自己的毛病，换个写法重试没用，告诉用户。

- **0**：任务已送达。输出里有 worker 地址。
- **2**：worker 卡在对话框上，任务**还没发**，输出里带屏幕内容。
  - 「信任此目录及其仓库」，且里面的仓库路径就是你在编排的仓库：`hc keys <地址> down enter`。同一仓库后面的 worktree 不会再弹。
  - 其他对话框按 failure.md 的「什么问用户」处理。
  - 处理完运行输出里给的 `orch deliver ...` 补发（brief 和 `--skill` 记着起它时的，不用重写）。**不要再 spawn 一次**。
- **3**：90 秒内没就绪，或者 hc 没确认送达。先 `hc read <地址>` 看清楚，不要盲目重发。
- **1 / 64**：配置、参数或 git 出错，看报错修。认不得的参数、缺值的选项、多出来的词都是 64，命令什么也没做。按计划拦下来的也是 1，报错里写了下一步：
  - `NO_PLAN`，编排还没有计划（`orch init` 之后没跑过 `orch plan`）：写 `plan.toml`，跑 `orch plan`，再来起。
  - `COMMAND_NOT_APPROVED`，项目 `.orch.toml` 想换启动命令，这一条用户还没看过（没问过，或者问过以后项目又改了）：把报错里的整条命令给用户看，再照提示运行 `orch init <run> --project-command yes`（或 `no`），然后重新起。`orch wait` 自动起评审时被这一条拦下的，以后不会自己补，也要你用 `orch spawn` 起。
  - `DESIGN_NOT_SETTLED`，技术方案还没定、定了以后又改过、这个任务在 `design.md` 里没有或者写着「待定」：照 design.md 定好，运行 `orch design <run>`，再来起。只拦会改代码的角色。
  - `UNCOMMITTED`，brief 或这个任务的方案里提到的文件还没提交：worker 在自己的目录里看不到它，或者看到的是旧的。报错里列了是哪几个，只提交这几个，再来起；里面有用户没说过的改动，先问用户。用不着它看到的，带 `--allow-uncommitted`。写绝对路径的不拦。
  - `DEPS_NOT_READY`，任务的依赖没到 verified：等。依赖的任务已经 `failed` / `abandoned`、等不到了，就改 `plan.toml` 去掉这个依赖，再跑一次 `orch plan`。
  - `FILES_BUSY`，有在跑的任务在改同一批文件：等它到 verified。确认要同时改（比如同一目录下互不相干的文件），带 `--allow-overlap`。只读的角色（评审、调研、架构）不受这一道拦。
  - `NO_SLOT`，那台的名额满了（`max_parallel`）：报错里列了占着的任务，等其中一个到 verified。名额对新编排生效，旧账本（升级前建的）照旧自己数。
  - `STOPPED`，`standing.md` 顶上有 `STOP`：见 failure.md 的「停止线」。
  - 失败到了 `max_attempts`（`ATTEMPT_LIMIT`），或任务已经是 `failed` / `abandoned`（`TASK_CLOSED`）：见 failure.md 的「重试」。
  - `ALREADY_STARTED`，另一个 `orch` 命令刚给这个任务起了同一个角色：不用再起。
  - `result = "review"` 的角色（评审）：缺 `--sha` 或 `--task-brief` 是 64；`--sha` 不是那台仓库里的提交（`COMMIT_NOT_FOUND`）、任务 brief 的 ACCEPTANCE 栏切不出验收点（`NO_ACCEPTANCE`）是 1。这些都起不了评审。
  - 评审要用的目录里还有人：实现者还在干活、没交结果（`WORKER_BUSY`），或者上一个评审者还没交（`UNDER_REVIEW`）。实现者的等它交了再起；评审者的等它交了、用 `orch result` 读过再起，评审一次只有一个。不等了，先 `hc kill` 它。

`orch result` 读到评审结果时分三步，前一步不过就退出，不往下走。先看格式（task 对不上、outcome、verdict、severity 不是规定的取值）：退出码 **1**，不出结论；按提示让这个 worker 只改格式、不改结论地重写一遍。再对照起评审时附上的验收点逐条核对：缺一条、多一条、判了 fail 却没有对应的 blocker 或 major、发现没有证据、提交号对不上，都退出码 **1**，不裁定；照提示让它补全，评错了提交的才重评（见 brief.md）；加这项之前起的评审，账本里没记验收点，不查这一步。都过了才原样打出结果文件，后面跟一段 `--- orch 核对`：结论（通过 / 要修 / 有验收点没验 / 待确认 / 结论不算数 / 没评成）、各严重度的条数、要修的条目、`followups.md` 要抄的行。最后一行写它记了什么账、下一步做什么。照这一段行动，不用回去数 findings。

`orch result` 另有退出码 **4**：结果文件已经打出来了，但这个角色是只读的（roles.toml 里 `read_only = true`，现在是评审、调研和架构），它的目录和起跑时不一样，输出里有改动清单；或者目录现在读不了，输出里是原因。这份结论先别用。

- 清单是它改的：评审结论作废。它用的是实现者的目录，先把它改的撤掉，再重评；没撤干净的，`orch spawn` 会拒绝。
- 改动落在仓库根目录（调研、架构直接跑在那里）：拿去问用户，不要自己还原。
- 清单是别人改的（比如你自己刚在仓库根目录动了文件）：结论照常用；评审没有要修的，用 `orch accept` 记成通过。
- 核对只看 HEAD 和没提交改动的清单：被 .gitignore 忽略的文件、本来就没提交的文件又改了内容，这两类看不见。
- 账本里没记快照的 worker（加这项核对之前起的）不核对，照常退出 0。

`orch result` 还有退出码 **6**：评审的结论是要修，而且修复在打转，或者评审到了轮数上限（`max_review_rounds`，默认 5）。结果文件和结论段已经打出来了，报错里写了是哪一种、下一步怎么做，按 failure.md 的「修复循环」办。到上限后 `orch spawn ... reviewer` 会拒绝再起，同样是 6（`REVIEW_LIMIT`）。打转只认两种看得见的事实：这一轮的代码和之前某一轮完全一样，或者这一轮要修的条目和上一轮一模一样。加这项之前起的评审，账本里没记代码指纹，只比条目。

worker 里运行 `orch` 命令都是退出码 **5**：worker 不向下派工，协调者自己的终端不受影响。唯一的例外是 `orch check`：实现者用它跑自己任务的 `verify`，由 orch 记账。

## 窗口命名

- tab 名 = 任务 + 阶段：`A 登录接口 · 实现` → `· 评审` → `· 修复 #1` → `A 登录接口 ✓`；熔断是 `✗`。tab 名由 `spawn`、`result`、`accept`、`mark` 跟着状态自动改，想显示别的用 `orch stage <run> <task> <阶段>`。
- pane 名 = 角色（`实现` / `评审` / `修复` / `调研` / `架构`），重试带 `#n`。
- hc 终端名 `orch-<run>-<task>-<role>-<4 位后缀>` 显示在 Agents 侧栏，挂在你下面。hc 限 32 个字符，放不下时去掉 run，还放不下就截短任务和角色；后缀保证不重名，不用为了名字长度改任务 id。
- 运行状态（working / blocked / done）由 Herdr 的状态点表示，名字里不写。
- 不切换用户正在看的 tab。还没开工的任务不建 tab。

## 活干完就关

`spawn`、`result`、`accept`、`mark`、`wait` 之后，orch 关掉活干完的 worker，它的分屏跟着消失，tab 里没有别人时 tab 也消失：

| 谁 | 什么时候算干完 |
|---|---|
| 评审 | 结论读过、记了账。停下来问的、结果不合格要重写的不算 |
| 来帮忙的调研、架构 | 结果读过 |
| 实现、修 bug、任务本身就是调研或技术方案 | 任务到了 verified / landed / failed / abandoned。之前一直留着，评审说要修还找它 |
| 换人接手以后的原实现者 | 新的起来就关，在不在干活都关：两个人不能同时改一个目录 |

- 还欠着结果的不关（比如 verified 以后又用 `orch tell` 派了活）。正在收尾的、状态查不到的、用户正看着的 tab，这次不关，下一条 orch 命令再看。
- 只关终端。分支、worktree、结果文件都留着，屏幕内容还能 `hc read <地址>`，到 `orch clean` 才清掉。它自己起的前台程序（比如 dev server）会一起结束，要留给用户自测的，由你用 hc 另起。
- 关掉以后还要改：起一个新的，它接着用原来的分支和目录。
- 升级前的账本不自动关。
