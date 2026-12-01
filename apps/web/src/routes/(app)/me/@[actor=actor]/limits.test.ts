import { describe, expect, it } from "vitest";
import { cardTextRefusal } from "./limits.ts";

describe("cardTextRefusal", () => {
  it("lets ordinary words through", () => {
    expect(cardTextRefusal("# Hello\n\nSome *words*.")).toBeNull();
    expect(cardTextRefusal("")).toBeNull();
  });

  it("allows 20,000 characters and refuses one more", () => {
    expect(cardTextRefusal("a".repeat(20_000))).toBeNull();
    expect(cardTextRefusal("a".repeat(20_001))).toMatch(/20,000 characters at most/);
  });

  it("refuses words that would not fit in a save, though under the character limit", () => {
    // Each of these takes nine bytes URL-encoded (%E6%BC%A2), so 3,000 of them pass the save's 24,576 bytes.
    expect(cardTextRefusal("漢".repeat(3_000))).toMatch(/too large to save/);
    expect(cardTextRefusal("漢".repeat(2_000))).toBeNull();
  });
});
