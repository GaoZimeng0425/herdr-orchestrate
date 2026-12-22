import { expect, test } from "bun:test";
import { readiness, launchArgv, workerRefusal } from "./ready";

const live = (state: string | null, app = "claude-code") => ({ state: "live", status: state === null ? undefined : { app, state } });

test("an agent that reported idle is ready", () => {
  expect(readiness(live("idle"))).toBe("ready");
});

test("an agent that finished its turn is ready for the next one", () => {
  expect(readiness(live("done"))).toBe("ready");
});

test("blocked means a dialog needs handling", () => {
  expect(readiness(live("blocked", "opencode"))).toBe("blocked");
});

test("no report yet means still booting", () => {
  expect(readiness(live(null))).toBe("booting");
});

test("working before any task means still booting", () => {
  expect(readiness(live("working"))).toBe("booting");
});

test("error is its own outcome", () => {
  expect(readiness(live("error"))).toBe("error");
});

test("a finished terminal has exited, whatever its last status", () => {
  expect(readiness({ state: "finished", status: { app: "claude-code", state: "idle" } })).toBe("exited");
  expect(readiness({ state: "finished" })).toBe("exited");
});

test("launch goes through an interactive login shell that execs the configured command, marked as a worker", () => {
  expect(launchArgv("/bin/zsh", "opencode --standalone --auto")).toEqual(["/bin/zsh", "-lic", "ORCH_WORKER=1 exec opencode --standalone --auto"]);
});

// [策略:补测] 下面两条是实现之后补的
test("orch refuses to run inside a worker terminal", () => {
  expect(workerRefusal({ ORCH_WORKER: "1" })).toContain("worker");
});

test("the coordinator's own terminal is not refused", () => {
  expect(workerRefusal({ HC_TERMINAL_ID: "t1" })).toBeUndefined();
});
