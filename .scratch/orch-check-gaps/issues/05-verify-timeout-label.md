# 05: verify 超时，告诉评审者的是「没过」

Status: needs-triage
Blocked by: None

- 现象：verify 跑到 `verify_minutes` 被停掉，评审者看到的是「没过（跑了 1 次）」。守则让它只重跑红的那几条，但日志里没有红的测试，整条命令也从来没跑完过。
- 原因：`Check` 只记 `passed`，`runLogged` 返回的 `late` 没有存下来。
- 建议的改法：记下是超时，`ranLines` 单独写成「跑了 N 分钟没跑完」。
- 位置：`src/state.ts` `Check`，`src/cmd-check.ts` `cmdCheck`，`src/checks.ts` `ranLines`
