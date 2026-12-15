import { describe, expect, test } from "vitest";
import { kindOf, reportBody, reportFrom } from "./report.ts";

const ROUTES = new Set(["/(app)/settings/profile"]);

describe("client error reports", () => {
  test("an error is named by its class and anything else by its type", () => {
    expect(kindOf(new TypeError("alice.example.com is missing"))).toBe("TypeError");
    expect(kindOf("a thrown string")).toBe("string");
    expect(kindOf(undefined)).toBe("undefined");
    const odd = new Error("x");
    odd.name = "not a word";
    expect(kindOf(odd)).toBe("Error");
  });

  test("a report survives its own form body", () => {
    const report = { route: "/(app)/settings/profile", kind: "TypeError", status: 500 };
    expect(reportFrom(reportBody(report).toString(), ROUTES)).toEqual(report);
    expect(reportFrom("route=%2Funmatched&kind=RangeError&status=0", ROUTES)).toEqual({
      route: "/unmatched",
      kind: "RangeError",
      status: 0,
    });
  });

  test("an unknown route, a bad kind or status, or another field is refused", () => {
    for (const body of [
      "route=%2Fsettings%2Fprofile&kind=TypeError&status=500",
      "route=%2Funmatched&kind=1Error&status=500",
      `route=%2Funmatched&kind=${"E".repeat(41)}&status=500`,
      "route=%2Funmatched&kind=TypeError&status=50",
      "route=%2Funmatched&kind=TypeError&status=500&url=x",
      "route=%2Funmatched&kind=TypeError&kind=TypeError",
      "",
    ])
      expect(reportFrom(body, ROUTES)).toBeUndefined();
  });
});
