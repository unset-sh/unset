import { describe, expect, test } from "bun:test";
import { ageDecision } from "./release-age.ts";

const hour = 60 * 60 * 1000;
const now = Date.parse("2026-11-28T12:00:00Z");

describe("ageDecision", () => {
  test("accepts a package published at least 72 hours ago", () => {
    expect(ageDecision(now - 72 * hour, now, undefined, undefined)).toBe("ok");
  });

  test("rejects a younger package with no exception", () => {
    expect(ageDecision(now - 71 * hour, now, undefined, undefined)).toBe("too-new");
  });

  test("accepts a younger package that fixes an advisory", () => {
    expect(
      ageDecision(now - hour, now, undefined, {
        name: "example",
        version: "1.0.1",
        advisory: "GHSA-example",
      }),
    ).toBe("ok");
  });

  test("accepts an already adopted package until its exception expires", () => {
    expect(
      ageDecision(
        now - hour,
        now,
        { name: "example", version: "1.0.0", removeAfter: "2026-11-29T00:00:00Z" },
        undefined,
      ),
    ).toBe("ok");
  });

  test("rejects an adopted package after the exception expires", () => {
    expect(
      ageDecision(
        now - hour,
        now,
        { name: "example", version: "1.0.0", removeAfter: "2026-11-28T00:00:00Z" },
        undefined,
      ),
    ).toBe("expired-exception");
  });
});
