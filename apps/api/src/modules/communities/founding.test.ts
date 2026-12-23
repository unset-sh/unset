import { describe, expect, test } from "bun:test";
import { checkFounding } from "./founding.ts";

describe("checkFounding", () => {
  test("trims the names and leaves out an empty description", () => {
    expect(checkFounding({ name: "riders", displayName: "  Riders ", description: "  " }, false)).toEqual({
      ok: true,
      displayName: "Riders",
    });
    expect(checkFounding({ name: "riders", displayName: "Riders", description: " Bikes " }, false)).toEqual({
      ok: true,
      displayName: "Riders",
      description: "Bikes",
    });
  });

  test("counts graphemes, not code units", () => {
    expect(checkFounding({ name: "flags", displayName: "🇨🇦".repeat(64) }, false).ok).toBe(true);
    expect(checkFounding({ name: "flags", displayName: "🇨🇦".repeat(65) }, false)).toEqual({
      ok: false,
      refusal: "invalid_request",
    });
    expect(checkFounding({ name: "a", displayName: "A", description: "x".repeat(301) }, false).ok).toBe(false);
    expect(checkFounding({ name: "a", displayName: "   " }, false)).toEqual({ ok: false, refusal: "invalid_request" });
  });

  test("keeps reserved names for official accounts", () => {
    expect(checkFounding({ name: "support", displayName: "Riders" }, false)).toEqual({
      ok: false,
      refusal: "handle_taken",
    });
    expect(checkFounding({ name: "riders", displayName: "Admin" }, false)).toEqual({
      ok: false,
      refusal: "name_reserved",
    });
    expect(checkFounding({ name: "support", displayName: "Admin" }, true)).toEqual({ ok: true, displayName: "Admin" });
  });

  test("takes a name of plain text on one line, with no direction control or invisible character", () => {
    for (const displayName of ["\u202Etesnu", "Ri\u2066ders", "Ri\u200Bders", "Ri\nders", "Ri\u0007ders"])
      expect([displayName, checkFounding({ name: "riders", displayName }, false)]).toEqual([
        displayName,
        { ok: false, refusal: "invalid_request" },
      ]);
    // Joiners stay: emoji and Persian need them.
    for (const displayName of ["👩‍🚀 Riders", "می\u200Cخواهم"])
      expect(checkFounding({ name: "riders", displayName }, false)).toEqual({ ok: true, displayName });
  });

  test("takes a description of plain text, line breaks included", () => {
    const about = (description: string) => checkFounding({ name: "a", displayName: "A", description }, false).ok;
    expect(about("Bikes\nand hills")).toBe(true);
    expect(about("Bikes\u0000")).toBe(false);
  });
});
