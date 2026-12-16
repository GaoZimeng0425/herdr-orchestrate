import { expect, test } from "bun:test";
import { adoptIds, coordinatorAddress, expandHome, onMachine, splitId } from "./machine";

test("a remote worker's new tab and pane are addressed on its own machine", () => {
  expect(adoptIds("mbp/t9")).toEqual({ tab: "mbp/adopt:tb:t9", pane: "mbp/adopt:p:t9" });
  expect(adoptIds("t9")).toEqual({ tab: "adopt:tb:t9", pane: "adopt:p:t9" });
});

test("ids split into machine and local id; local ids have no machine", () => {
  expect(splitId("mbp/tb123")).toEqual({ machine: "mbp", id: "tb123" });
  expect(splitId("tb123")).toEqual({ id: "tb123" });
});

test("commands for another machine go through hc exec, local ones run as they are", () => {
  expect(onMachine("mbp", ["git", "status"], 30)).toEqual(["hc", "exec", "--on", "mbp", "--timeout", "30", "--", "git", "status"]);
  expect(onMachine(undefined, ["git", "status"])).toEqual(["git", "status"]);
});

test("a remote worker reports to the coordinator through the coordinator's machine name", () => {
  expect(coordinatorAddress("t25p", "home-mac")).toBe("home-mac/t25p");
  expect(coordinatorAddress("t25p", undefined)).toBe("t25p");
});

test("~ in a machine's repo expands to that machine's home", () => {
  expect(expandHome("~/code/app", "/Users/g")).toBe("/Users/g/code/app");
  expect(expandHome("/abs/app", "/Users/g")).toBe("/abs/app");
});
