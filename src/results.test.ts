import { describe, expect, test } from "bun:test";
import { foreignResultPaths, pickResult, resultName } from "./results";

describe("resultName", () => {
  test("carries the round so a second review does not overwrite the first", () => {
    expect(resultName("A", "reviewer", 1)).not.toBe(resultName("A", "reviewer", 2));
  });
});

describe("pickResult", () => {
  test("reads the latest worker's own round", () => {
    expect(pickResult("A", "reviewer", 2, ["A-reviewer-1.json", "A-reviewer-2.json"])).toBe("A-reviewer-2.json");
  });

  test("an unwritten latest round is not answered with the previous round", () => {
    expect(pickResult("A", "reviewer", 2, ["A-reviewer-1.json"])).toBeUndefined();
  });

  test("a run started before rounds existed still finds its old file", () => {
    expect(pickResult("A", "implementer", 1, ["A-implementer.json"])).toBe("A-implementer.json");
  });

  test("once rounds exist the old file is no longer used", () => {
    expect(pickResult("A", "reviewer", 2, ["A-reviewer.json", "A-reviewer-1.json"])).toBeUndefined();
  });

  test("without a worker record it takes the highest round", () => {
    expect(pickResult("A", "reviewer", undefined, ["A-reviewer-2.json", "A-reviewer-10.json", "A-reviewer-9.json"])).toBe("A-reviewer-10.json");
  });

  test("another task or role sharing a prefix is not picked up", () => {
    expect(pickResult("A", "reviewer", undefined, ["AB-reviewer-3.json", "A-reviewer-x-1.json"])).toBeUndefined();
  });
});

describe("foreignResultPaths", () => {
  test("finds result paths a brief spells out itself", () => {
    expect(foreignResultPaths("写到 .orch/r/results/A-reviewer-2.json 里")).toEqual(["results/A-reviewer-2.json"]);
  });

  test("a brief that only mentions question files is fine", () => {
    expect(foreignResultPaths("长说明见 results/A-implementer-q1.md")).toEqual([]);
  });
});
