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
    expect(m.leadHit).toBe(1);
    expect(m.exactSet).toBe(1);
    expect(m.tierAgreement).toBe(1);
    expect(m.sensitive).toEqual({ precision: 1, recall: 1 });
  });

  test("suggesting nothing misses every labelled lead but is right about tasks needing no role", () => {
    const m = evaluate(
      labelled,
      labelled.map((c) => ({ ...labelPick(c), specialists: [] })),
    );
    expect(m.suggested).toBe(0);
    expect(m.setRecall).toBe(0);
    expect(m.leadHit).toBeCloseTo(labelled.filter((c) => c.specialists.length === 0).length / labelled.length, 2);
  });

  test("a supporting role that is missed lowers recall but not the lead hit", () => {
    const [one, two] = [
      { ...(labelled[0] as Case), specialists: ["a", "b"] },
      { ...(labelled[1] as Case), specialists: ["c"] },
    ];
    const m = evaluate(
      [one, two],
      [
        { ...labelPick(one), specialists: ["a"] },
        { ...labelPick(two), specialists: ["c", "x"] },
      ],
    );
    expect(m.leadHit).toBe(1);
    expect(m.setRecall).toBeCloseTo(2 / 3, 2);
    expect(m.setPrecision).toBeCloseTo(2 / 3, 2);
    expect(m.exactSet).toBe(0);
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
  test("names every row whose words appear, and none when no row matches", () => {
    expect(baselinePick("Add a new lexicon for galleries").specialists).toEqual(["atproto-engineer"]);
    expect(baselinePick("Rename one local variable in a single file.").specialists).toEqual([]);
  });
});

describe("pickFromReading", () => {
  const reading = {
    specialist: { "api-engineer": 0.55, "data-engineer": 0.2 },
    difficulty: 2,
    sensitive: 0.1,
    review: 0.1,
  };

  test("suggests every role at or above the threshold", () => {
    expect(pickFromReading(reading, 0.5).specialists).toEqual(["api-engineer"]);
    expect(pickFromReading(reading, 0.2).specialists).toEqual(["api-engineer", "data-engineer"]);
    expect(pickFromReading(reading, 0.6).specialists).toEqual([]);
  });

  test("keeps the top role as lead when it is over the lead floor but under the threshold", () => {
    expect(pickFromReading(reading, 0.6, 0.5).specialists).toEqual(["api-engineer"]);
  });

  test("a lower sensitive threshold raises the tier", () => {
    expect(tierFor(2, 0.4, 0.7)).toBe("sonnet");
    expect(tierFor(2, 0.4, 0.3)).toBe("opus");
  });
});
