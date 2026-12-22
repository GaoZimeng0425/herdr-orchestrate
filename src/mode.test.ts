import { describe, expect, test } from "bun:test";
import { landingFor, parseRunMode, pickRunMode } from "./mode";

describe("parseRunMode", () => {
  test("accepts the three levels", () => {
    expect(parseRunMode("plan")).toBe("plan");
    expect(parseRunMode("auto")).toBe("auto");
    expect(parseRunMode("bypass")).toBe("bypass");
  });

  test("an unknown level is an error naming the allowed ones", () => {
    expect(() => parseRunMode("yolo")).toThrow("plan / auto / bypass");
  });
});

describe("landingFor", () => {
  test("plan never lets the coordinator merge, whatever the config says", () => {
    expect(landingFor("plan", "full")).toBe("stack");
  });

  test("bypass merges once review passes, whatever the config says", () => {
    expect(landingFor("bypass", "stack")).toBe("full");
  });

  test("auto follows the configured landing", () => {
    expect(landingFor("auto", "stack")).toBe("stack");
    expect(landingFor("auto", "full")).toBe("full");
  });
});

describe("pickRunMode", () => {
  test("the command line wins over the ledger and the config, and says where it came from", () => {
    expect(pickRunMode("bypass", "plan", "auto")).toEqual({ mode: "bypass", source: "flag" });
  });

  test("re-running init keeps the level already in the ledger", () => {
    expect(pickRunMode(undefined, "plan", "auto")).toEqual({ mode: "plan", source: "ledger" });
  });

  test("falls back to the configured default", () => {
    expect(pickRunMode(undefined, undefined, "auto")).toEqual({ mode: "auto", source: "config" });
  });

  test("with nothing chosen anywhere it leaves the question to the user", () => {
    expect(pickRunMode(undefined, undefined, undefined)).toBeUndefined();
  });

  test("a bad level on the command line is rejected, not ignored", () => {
    expect(() => pickRunMode("full", "plan", "auto")).toThrow("级别");
  });
});
