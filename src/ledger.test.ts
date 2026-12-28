import { describe, expect, test } from "bun:test";
import { LEDGER_HEADER, lastReview, lastVerdict, ledgerLine, patchUnit, stateAfterReview, unitRow } from "./ledger";
import { UNITS_HEADER } from "./plan";

const units = `${UNITS_HEADER}\nA\t登录\timplementer\t\trunning\tb\tw\tt1\t0\tx.md\nAB\t别的\timplementer\tA\tpending\t\t\t\t0\t\n`;

describe("patchUnit", () => {
  test("changes only the named columns of the named task", () => {
    const next = patchUnit(units, "A", { state: "review" });
    expect(unitRow(next, "A")).toEqual({ ...unitRow(units, "A"), state: "review" });
    expect(unitRow(next, "AB")).toEqual(unitRow(units, "AB")!);
  });

  test("a task that is not in the table gets a row", () => {
    expect(unitRow(patchUnit(units, "C", { title: "新的", state: "running" }), "C")).toMatchObject({ title: "新的", state: "running", attempts: "0" });
  });

  test("tabs and newlines cannot break a row", () => {
    expect(unitRow(patchUnit(units, "A", { title: "a\tb\nc" }), "A")).toMatchObject({ title: "a b c", role: "implementer" });
  });
});

describe("lastVerdict", () => {
  const row = (task: string, sha: string, evidence = "e") => ({ task, branch: "b", head_sha: sha, verdict: "unit-test-verified", conclusion: "pass", by: "t1", evidence });
  const ledger = [LEDGER_HEADER, ledgerLine(row("A", "1")), ledgerLine(row("A", "2", "多行\n理由")), ledgerLine(row("AB", "3")), ""].join("\n");

  test("is the newest one of that task only", () => {
    expect(lastVerdict(ledger, "A")).toEqual(row("A", "2", "多行 理由"));
    expect(lastVerdict(ledger, "C")).toBeUndefined();
  });
});

describe("lastReview", () => {
  const row = (conclusion: string, evidence: string) => ledgerLine({ task: "A", branch: "b", head_sha: "1", verdict: "v", conclusion, by: "t1", evidence });
  const judged = (c: string) => ["pass", "accepted"].includes(c);

  test("a later round on the same commit that was blocked does not stand in for the one that counted", () => {
    const ledger = [LEDGER_HEADER, row("pass", "results/A-reviewer-1.json"), row("blocked", "results/A-reviewer-2.json"), ""].join("\n");
    expect(lastReview(ledger, "A", judged)).toEqual({ sha: "1", file: "results/A-reviewer-1.json" });
  });

  test("one the coordinator accepted still leads to the review behind it", () => {
    const ledger = [LEDGER_HEADER, row("unverified", "results/A-reviewer-1.json"), row("accepted", "真机上补验过"), ""].join("\n");
    expect(lastReview(ledger, "A", judged)).toEqual({ sha: "1", file: "results/A-reviewer-1.json", accepted: "真机上补验过" });
  });
});

describe("stateAfterReview", () => {
  test("pass verifies, fix sends it back, anything else waits for the coordinator", () => {
    expect(stateAfterReview("review", "pass")).toBe("verified");
    expect(stateAfterReview("review", "fix")).toBe("fixing");
    for (const c of ["unverified", "confirm", "blocked", "stale", "tainted", undefined]) expect(stateAfterReview("review", c)).toBe("review");
  });

  test("only a task under review can be verified", () => {
    for (const s of ["running", "fixing", "landed", "abandoned", "failed"]) expect(stateAfterReview(s, "pass")).toBe(s);
  });

  test("a verdict that turns into a fix takes back verified, not what already landed or ended", () => {
    expect(stateAfterReview("verified", "fix")).toBe("fixing");
    for (const s of ["running", "landed", "abandoned", "failed"]) expect(stateAfterReview(s, "fix")).toBe(s);
  });
});
