import { describe, expect, test } from "vitest";
import { breakEnd, breakUntil } from "./break.ts";

const NOW = Date.parse("2026-12-09T08:00:00Z");

describe("take a break", () => {
  test("a break ends the chosen number of days from now", () => {
    expect(breakEnd(3, NOW)).toBe(String(NOW + 3 * 86_400_000));
    expect(breakEnd(2, NOW)).toBeNull();
  });

  test("a break runs until its end and then is over", () => {
    const end = breakEnd(1, NOW);
    expect(breakUntil(end, NOW)).toBe("2026-12-10T08:00:00.000Z");
    expect(breakUntil(end, NOW + 86_400_000)).toBeNull();
  });

  test("no cookie, or an end too far ahead to be one we set, is no break", () => {
    expect(breakUntil(null, NOW)).toBeNull();
    expect(breakUntil(String(NOW + 30 * 86_400_000), NOW)).toBeNull();
  });
});
