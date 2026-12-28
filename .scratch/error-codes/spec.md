# 报错带 code 和 message

Status: done

## Problem Statement

`orch` 的报错只有退出码和一句话。光退出码 1 底下就有一百来种错，还有四十来处直接抛的错没有统一的样子。读报错的是 agent，要把整句话读懂才知道是哪一种；同一个原因在两个命令里说法不一样，不同的原因又可能合在一句里（「没有计划，或者账本是升级前建的」）。

用户的要求：每次报错都有具体原因，有 code 和 message，agent 一眼就知道是什么问题；不要一直靠加参数打补丁。

## Solution

一张表（`src/errors.ts`）列出全部的错，每个 `code` 对应一个退出码。报错一律是 `orch <命令>: [CODE] 说明`。

## Implementation Decisions

- 同一种错在哪个命令里报都用同一个 `code`；要分得清的就是两个 `code`，不在 message 里猜。
- 退出码由 `code` 决定，抛错的地方不再自己写数字。因此变了两种，见下面的 Comments，其余照旧。
- 不是报错、但会挡住下一步的提醒（验过的任务又要修，名额或文件给了别人），也带同样的 `code`。
- `orch` 里面再运行一次 `orch` 失败了的（`orch verify` 起评审），外面报的是里面那个 `code`。
- 没预料到的错标成 `INTERNAL`。
- 为什么这么定、没选哪些，见 ADR 0013。

## Out of Scope

- `orch wait` 说明为什么没有自动起评审的那几句（验收点少了、分支对不上），是给协调者看的情况，不是报错，没有加 `code`。
- `hc`、`git` 自己的报错原样带上，不翻译。

## Comments

### 2026-12-28 做完第一版

改了什么：

- 新文件 `src/errors.ts`；`Exit` 从 `context.ts` 搬过来，收 `code` 不收数字。一百六十来处报错都给了 `code`，原来直接抛 `Error` 的也改了。
- 顺着改准的：编排名打错时，几个命令原来报「没有计划」，现在报 `NO_RUN`；`orch verify` 把「没有计划」和「账本是升级前建的」分开说；不认识的命令原来只打用法，现在说清楚是哪个词不认识。
- 退出码变了两种，因为同一种错以前有两个数字：评审到了轮数上限，`orch spawn` 和里面再起评审的 `orch verify` 从 1 改成 6；`--effort` 写错从 1 改成 64。
- 用的人那边的错不再混进 `INTERNAL`：`.orch.toml` 语法错带上是哪个文件（`BAD_CONFIG`），命令没装（`COMMAND_FAILED`），账本写坏（`LEDGER_BROKEN`），给的路径是目录（`FILE_NOT_FOUND`）。
- `references/window.md`、讲解页、用法说明、`AGENTS.md`、ADR 0013 跟着改。

独立评审一轮（另一个 agent，只读，连同 `.scratch/orch-check-gaps/` 的 03、04、05 一起看），和报错有关的：1 个 major（用的人那边的错被标成 `INTERNAL`），3 个 minor（变了的退出码没写全、目录在别的提交上用了两个 `code`、`orch check` 把几种原因挤在一起），都修了。修完以后没有再请人评。

怎么验的：

- 新文件 `src/errors.test.ts`：报错的样子、没带 `code` 的、表里没人用的都拦。先看红再改。
- `bun test --changed` 315 条；另跑 base、fix、record、shared-dir、wait、auto-review 的端到端测试 110 条，都是 0 失败。design、close、handoff 的端到端测试，design 在评审前跑过（全过），另两个没跑。
- 类型检查：没有新增错误，还是 `cmd-verify.ts` 里原来的 5 个。

没验：

- 没跑全量，没用真的 `hc` 和真的 worker。
- 讲解页只改了一句话，没在浏览器里看。
