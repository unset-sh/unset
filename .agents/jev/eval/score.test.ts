import { describe, expect, test } from "bun:test";
import cases from "./cases.json" with { type: "json" };
import { baselinePick, evaluate, labelPick, pickFromReading, tierFor, type Case } from "./score";

describe("tierFor", () => {
  test("easy work goes to Haiku, ordinary work to Sonnet, hard work to Opus", () => {
    expect(tierFor(0.9, 0)).toBe("haiku");
    expect(tierFor(2, 0)).toBe("sonnet");
    expect(tierFor(2.6, 0)).toBe("opus");
  });

  test("a sensitive task goes to Opus however easy it looks", () => {
    expect(tierFor(0.5, 0.8)).toBe("opus");
    expect(tierFor(0.5, 0.6)).toBe("haiku");
  });
});

describe("evaluate", () => {
  const labelled = cases.cases as Case[];

  test("the labels agree with themselves", () => {
    const m = evaluate(labelled, labelled.map(labelPick));
    expect(m.specialistAccuracy).toBe(1);
    expect(m.tierAgreement).toBe(1);
    expect(m.sensitive).toEqual({ precision: 1, recall: 1 });
  });

  test("a method that declines to suggest counts as wrong overall but not when it suggested", () => {
    const picks = labelled.map((c, i) => ({ ...labelPick(c), specialist: i === 0 ? c.specialist : null }));
    const m = evaluate(labelled, picks);
    expect(m.specialistSuggested).toBeCloseTo(1 / labelled.length, 2);
    expect(m.specialistAccuracyWhenSuggested).toBe(1);
    expect(m.specialistAccuracy).toBeLessThan(0.05);
  });

  test("every case has a label for each question", () => {
    for (const c of labelled) {
      expect(c.task.length).toBeGreaterThan(5);
      expect(c.difficulty).toBeGreaterThanOrEqual(0);
      expect(c.difficulty).toBeLessThanOrEqual(4);
    }
  });
});

describe("baselinePick", () => {
  test("matches the first row whose words appear, and falls back to none", () => {
    expect(baselinePick("Add a new lexicon for galleries").specialist).toBe("atproto-engineer");
    expect(baselinePick("Rename one local variable in a single file.").specialist).toBe("none");
  });
});

describe("pickFromReading", () => {
  const reading = {
    specialist: { "api-engineer": 0.55, "data-engineer": 0.2 },
    difficulty: 2,
    sensitive: 0.1,
    review: 0.1,
  };

  test("suggests the most likely role only when it reaches the threshold", () => {
    expect(pickFromReading(reading, 0.5).specialist).toBe("api-engineer");
    expect(pickFromReading(reading, 0.6).specialist).toBeNull();
  });

  test("a lower sensitive threshold raises the tier", () => {
    expect(tierFor(2, 0.4, 0.7)).toBe("sonnet");
    expect(tierFor(2, 0.4, 0.3)).toBe("opus");
  });
});
