# 03: 同一个提交红了，可以整条反复重跑

Status: needs-triage
Blocked by: None

- 现象：verify 必定失败时，同一个提交上连续运行 6 次 `orch check`，6 次都完整执行。
- 原因：「不拿整套反复试、红的每条最多单独重跑 3 次」只写在守则里。`cmdCheck` 数了之前红过几次，只用来写提示。
- 建议的改法：同一个提交上整条重跑设上限，到了就让它按守则「红了的测试」处理。
- 位置：`src/cmd-check.ts` `cmdCheck`
