import { describe, expect, test } from "bun:test";
import { parseArgs } from "./args";
import { Exit } from "./errors";

const spec = { pos: 1, opts: ["brief", "skill"], bools: ["dry-run"] };

describe("parseArgs", () => {
  test("splits positionals, options and switches", () => {
    const a = parseArgs(["r", "--skill", "x", "--skill", "y", "--dry-run"], spec);
    expect(a.pos).toEqual(["r"]);
    expect(a.opt.skill).toEqual(["x", "y"]);
    expect(a.bool.has("dry-run")).toBe(true);
  });

  test("a switch does not swallow the word after it", () => {
    const a = parseArgs(["--dry-run", "r"], spec);
    expect(a.pos).toEqual(["r"]);
    expect(a.bool.has("dry-run")).toBe(true);
  });

  test("a misspelt flag is refused and the known ones are listed", () => {
    expect(() => parseArgs(["r", "--dryrun"], spec)).toThrow(Exit);
    expect(() => parseArgs(["r", "--dryrun"], spec)).toThrow(/--dryrun.*--dry-run/);
    expect(() => parseArgs(["r", "--dry-run=true"], spec)).toThrow(Exit);
  });

  test("an option without its value is refused", () => {
    expect(() => parseArgs(["r", "--brief"], spec)).toThrow(/--brief/);
    expect(() => parseArgs(["r", "--brief", "--dry-run"], spec)).toThrow(/--brief/);
  });

  test("a word nobody reads is refused", () => {
    expect(() => parseArgs(["r", "dry-run"], spec)).toThrow(/dry-run/);
  });
});
