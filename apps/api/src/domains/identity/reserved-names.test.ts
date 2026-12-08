import { describe, expect, test } from "bun:test";
import { isReservedName } from "./reserved-names.ts";

describe("reserved names", () => {
  test("a reserved name matches whatever its case, spacing, width or accents", () => {
    for (const name of [
      "Unset",
      "support",
      "Unset Support",
      "UNSET_support",
      "unset-help",
      "Ｓｕｐｐｏｒｔ",
      "Ádmin",
      "mod­erator",
    ])
      expect(isReservedName(name)).toBe(true);
  });

  test("a name that only contains a reserved word is free", () => {
    for (const name of ["Sunset", "Help me", "Admin of cats", "Alex", "staffordshire", ""])
      expect(isReservedName(name)).toBe(false);
  });
});
