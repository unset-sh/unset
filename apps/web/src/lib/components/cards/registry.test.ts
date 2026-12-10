import { CARD_TYPES } from "@unset-sh/card-grid";
import { describe, expect, test } from "vitest";
import { bleeds, bodyOf, CARD_KINDS, cardName, KIND_ORDER } from "./registry.ts";

describe("the card registry", () => {
  test("lists every kind the board's rules know, once, text first", () => {
    expect([...KIND_ORDER].sort()).toEqual(Object.keys(CARD_TYPES).sort());
    expect(new Set(KIND_ORDER).size).toBe(KIND_ORDER.length);
    expect(KIND_ORDER[0]).toBe("text");
  });

  test("each kind has its own body, name and icon", () => {
    const bodies = KIND_ORDER.map((kind) => bodyOf(kind));
    expect(new Set(bodies).size).toBe(KIND_ORDER.length);
    for (const kind of KIND_ORDER) {
      expect(bodyOf(kind)).toBe(CARD_KINDS[kind].body);
      expect(CARD_KINDS[kind].icon).toMatch(/^tabler:/);
    }
    expect(cardName("pictures")).toBe("Pictures card");
    expect(cardName("unknown")).toBe("A card from another app");
  });

  test("only pictures, code and embeds run to the card's edge, the kinds with no filled surface", () => {
    expect(KIND_ORDER.filter(bleeds)).toEqual(["pictures", "code", "embed"]);
    for (const kind of KIND_ORDER) expect(bleeds(kind)).toBe(!CARD_TYPES[kind].surfaces.includes("filled"));
  });
});
