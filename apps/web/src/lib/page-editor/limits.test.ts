import { describe, expect, it } from "vitest";
import { cardTextRefusal } from "./limits.ts";

describe("cardTextRefusal", () => {
  it("lets ordinary words through", () => {
    expect(cardTextRefusal("# Hello\n\nSome *words*.")).toBeNull();
  });

  it("refuses blank words, which a save would not write", () => {
    const blank = "A card needs some text. To remove it, delete the card.";
    expect(cardTextRefusal("")).toBe(blank);
    expect(cardTextRefusal(" \r\n\t")).toBe(blank);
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

  it("measures the words as the save sends them, with line ends as \\n", () => {
    // 3,500 lines of "a\r\n" are 24,500 bytes URL-encoded; sent as "a\n" they are 14,000.
    expect(cardTextRefusal("a\r\n".repeat(3_500))).toBeNull();
  });
});
