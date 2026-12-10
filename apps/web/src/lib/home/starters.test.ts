import { describe, expect, test } from "vitest";
import { starters } from "./starters.ts";

describe("starters", () => {
  test("a new member sees every first step, none done", () => {
    const shown = starters({ profile: {}, cards: 0 });
    expect(shown?.map((step) => [step.id, step.done])).toEqual([
      ["picture", false],
      ["about", false],
      ["card", false],
    ]);
  });

  test("steps the member has done are ticked from what they saved", () => {
    const shown = starters({ profile: { avatar: "bafy", description: "Hi" }, cards: 0 });
    expect(shown?.filter((step) => step.done).map((step) => step.id)).toEqual(["picture", "about"]);
  });

  test("a blank description does not count as written", () => {
    expect(starters({ profile: { description: "  " }, cards: 1 })?.find((s) => s.id === "about")?.done).toBe(false);
  });

  test("the card goes away once everything is done", () => {
    expect(starters({ profile: { avatar: "bafy", description: "Hi" }, cards: 2 })).toBeNull();
  });

  test("a step that could not be read is left out rather than shown as not done", () => {
    expect(starters({ profile: null, cards: 0 })?.map((step) => step.id)).toEqual(["card"]);
    expect(starters({ profile: {}, cards: null })?.map((step) => step.id)).toEqual(["picture", "about"]);
    expect(starters({ profile: null, cards: null })).toBeNull();
  });
});
