import { describe, expect, test } from "bun:test";
import checks from "./checks.json" with { type: "json" };
import { evaluateChecks, type RuleCase } from "./checks-score.ts";

const cases = checks.cases as RuleCase[];

describe("evaluateChecks", () => {
  test("a perfect reader finds every breaking subject and nothing else", () => {
    const m = evaluateChecks(
      cases,
      cases.map((c) => (c.breaks ? 0.9 : 0.1)),
      0.5,
    );
    expect(m).toMatchObject({ accuracy: 1, precision: 1, recall: 1, falseAlarms: [], missed: [] });
  });

  test("names the false alarms and the misses", () => {
    const m = evaluateChecks(
      [
        { id: "a", rule: "R", breaks: true, subject: "" },
        { id: "b", rule: "R", breaks: false, subject: "" },
      ],
      [0.2, 0.8],
      0.5,
    );
    expect(m.missed).toEqual(["a"]);
    expect(m.falseAlarms).toEqual(["b"]);
  });

  test("every rule a case names has evidence and a source", () => {
    for (const c of cases) {
      const rule = (checks.rules as Record<string, { evidence: string; source: string }>)[c.rule];
      expect(rule?.evidence.length).toBeGreaterThan(20);
      expect(rule?.source.length).toBeGreaterThan(5);
    }
  });
});
