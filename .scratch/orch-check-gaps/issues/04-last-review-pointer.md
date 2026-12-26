# 04: 整体评审「接着上次的」会指错

Status: needs-triage
Blocked by: None

- 现象一：计划里的整体验收标准中间插进一条，再运行 `orch verify`，新的评审者被要求「按文字对」上次的标准，但上次的结果文件里只有编号，说明里也没有指到上次的 brief，它没有文字可对，按编号对就错位。
- 现象二：同一个提交先评过一次（pass），改了标准又评一次、被环境挡住（blocked），第三个评审者拿到的「上次结果」是被挡住的那份。
- 原因：`sinceLast` 只给了结果文件。`lastReview` 找提交时按结论过滤，接着按提交找结果文件时没有过滤。
- 建议的改法：说明里同时给上次的 brief（`briefs/final-<n>.md`）；找文件时用同一个过滤条件。
- 位置：`src/cmd-verify.ts` `sinceLast`，`src/ledger.ts` `lastReview`
