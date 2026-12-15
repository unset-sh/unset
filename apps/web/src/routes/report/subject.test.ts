import { describe, expect, test } from "vitest";
import { isReportSubject } from "./subject.ts";

describe("isReportSubject", () => {
  test("takes an account or one record", () => {
    expect(isReportSubject("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")).toBe(true);
    expect(isReportSubject("did:web:example.com")).toBe(true);
    expect(isReportSubject("at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.card/3jzfcijpj2z2a")).toBe(true);
  });

  test("refuses anything else", () => {
    for (const value of [
      undefined,
      "",
      "https://example.com",
      "did:plc:short",
      "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.card",
      "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.card/3jzf/x",
      "at://alice.test/sh.unset.card/3jzfcijpj2z2a",
    ]) {
      expect(isReportSubject(value)).toBe(false);
    }
  });
});
