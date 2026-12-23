// Who sees a profile, as the member's main page (sh.unset.actor.page/self) says.
import { describe, expect, test } from "bun:test";
import { authzLevel, cardVisibility, narrows, readVisibility, type Visibility, withVisibility } from "./visibility.ts";

const NOW = "2026-11-25T15:00:00.000Z";
const CARD = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.card/3lbqkr2kd2c2a";

describe("reading the level", () => {
  test("no page, or no level on it, is public; a level this version does not know is owner-only", () => {
    expect(readVisibility(null)).toBe("public");
    expect(readVisibility({ cards: [] })).toBe("public");
    for (const level of ["public", "signed-in", "owner-only"] as const) {
      expect(readVisibility({ visibility: level })).toBe(level);
    }
    for (const unknown of ["acquaintances", "", 7, null])
      expect(readVisibility({ visibility: unknown })).toBe("owner-only");
  });
});

describe("writing the level", () => {
  test("a first page is the level and createdAt", () => {
    expect(withVisibility("signed-in", null, NOW)).toEqual({
      ok: true,
      record: {
        $type: "sh.unset.actor.page",
        visibility: "signed-in",
        createdAt: NOW,
      },
    });
  });

  test("the cards, createdAt and fields this version does not know are kept", () => {
    const existing = {
      $type: "sh.unset.actor.page" as const,
      cards: [{ uri: CARD }],
      visibility: "public",
      theme: "dusk",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    expect(withVisibility("owner-only", existing, NOW)).toEqual({
      ok: true,
      record: { ...existing, visibility: "owner-only" },
    });
  });

  test("a stored page another client broke keeps its other fields as they are; only visibility is written", () => {
    for (const broken of [
      { cards: "x" },
      { cards: [{ uri: "not-a-uri" }] },
      { visibility: 7 },
      { createdAt: "soon" },
    ]) {
      expect(withVisibility("public", broken, NOW)).toEqual({
        ok: true,
        record: {
          createdAt: NOW,
          ...broken,
          visibility: "public",
          $type: "sh.unset.actor.page",
        },
      });
    }
  });

  test("a narrowing lets fewer people in", () => {
    expect(narrows("public", "signed-in")).toBe(true);
    expect(narrows("signed-in", "owner-only")).toBe(true);
    expect(narrows("owner-only", "public")).toBe(false);
    expect(narrows("public", "public")).toBe(false);
  });
});

describe("a card's visibility", () => {
  test("follows the page when the card names none, and the stricter of the two otherwise", () => {
    const levels: readonly Visibility[] = ["public", "signed-in", "owner-only"];
    const table = levels.map((card) => levels.map((page) => cardVisibility(page, card)));
    expect(table).toEqual([
      ["public", "signed-in", "owner-only"],
      ["signed-in", "signed-in", "owner-only"],
      ["owner-only", "owner-only", "owner-only"],
    ]);
    expect(levels.map((page) => cardVisibility(page, undefined))).toEqual([...levels]);
  });

  test("a value this version does not know is owner-only", () => {
    expect(cardVisibility("public", "acquaintances")).toBe("owner-only");
  });
});

describe("audiences", () => {
  test("moving inward narrows access and moving outward broadens it", () => {
    expect(narrows("followers", "friends")).toBe(true);
    expect(narrows("friends", "chosen")).toBe(true);
    expect(narrows("public", "followers")).toBe(true);
    expect(narrows("followers", "public")).toBe(false);
    expect(narrows("chosen", "friends")).toBe(false);
    expect(narrows("friends", "followers")).toBe(false);
    expect(narrows("owner-only", "only-me")).toBe(false);
  });

  test("a card uses the stricter level of the cumulative page and card audiences", () => {
    expect(cardVisibility("friends", "chosen")).toBe("chosen");
    expect(cardVisibility("followers", "friends")).toBe("friends");
    expect(cardVisibility("chosen", "friends")).toBe("chosen");
    expect(cardVisibility("public", "followers")).toBe("followers");
    expect(cardVisibility("followers", "public")).toBe("followers");
  });

  test("the authorizer records followers, friends and the people chosen as the member's alone", () => {
    expect(["followers", "friends", "chosen", "only-me"].map((v) => authzLevel(v as Visibility))).toEqual([
      "owner-only",
      "owner-only",
      "owner-only",
      "owner-only",
    ]);
    expect(authzLevel("public")).toBe("public");
  });
});
