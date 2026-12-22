// Who sees a profile, as the member's main page (sh.unset.actor.page/self) says, and the operations that change it.
import { describe, expect, test } from "bun:test";
import type { ReadAt } from "../authz/index.ts";
import type { Did } from "../identity/index.ts";
import { createProfileVisibility, type PageStore } from "../profile/operations.ts";
import { authzLevel, cardVisibility, narrows, readVisibility, type Visibility, withVisibility } from "./visibility.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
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
      record: { $type: "sh.unset.actor.page", visibility: "signed-in", createdAt: NOW },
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
        record: { createdAt: NOW, ...broken, visibility: "public", $type: "sh.unset.actor.page" },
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

/**
 * A page store over one record, and an authorizer that remembers each level in order.
 * `landThenFail` stores the write, then answers as a lost response. `conflictWith` is the page another save left;
 * this save loses the swap. `rereadFails` is a load that works once, then cannot be repeated.
 */
function world(
  options: {
    stored?: unknown;
    saveFails?: boolean;
    landThenFail?: boolean;
    conflictWith?: unknown;
    rereadFails?: boolean;
    factFails?: (visibility: Visibility) => boolean;
    factFailsTimes?: number;
  } = {},
) {
  let value: unknown = options.stored ?? null;
  let reads = 0;
  let factFailures = 0;
  const events: string[] = [];
  const store: PageStore = {
    load: async () => {
      reads += 1;
      if (options.rereadFails === true && reads > 1) return { ok: false, failure: "pds_unreachable" };
      return { ok: true, value };
    },
    save: async (_did, build) => {
      if (options.saveFails) {
        events.push("write failed");
        return { ok: false, failure: "pds_unreachable" };
      }
      const built = build(value);
      if (!built.ok) return built;
      if (options.landThenFail) {
        value = built.record;
        events.push(`page ${String(built.record.visibility)}`);
        events.push("write failed");
        return { ok: false, failure: "pds_unreachable" };
      }
      if ("conflictWith" in options) {
        value = options.conflictWith;
        events.push("write conflict");
        return { ok: false, failure: "conflict" };
      }
      value = built.record;
      events.push(`page ${String(built.record.visibility)}`);
      return { ok: true };
    },
  };
  const visibility = createProfileVisibility({
    store,
    facts: {
      readingNow: async () => "2026-12-05 12:00:00+00" as ReadAt,
      recordProfileVisibility: async (_did, level) => {
        if (options.factFails?.(level) || factFailures < (options.factFailsTimes ?? 0)) {
          factFailures += 1;
          events.push(`fact ${level} failed`);
          throw new Error("openfga down");
        }
        events.push(`fact ${level}`);
      },
    },
    now: () => NOW,
    pause: async () => undefined,
  });
  return { visibility, events, value: () => value };
}

describe("changing who sees the profile", () => {
  test("a widening writes the page, then tells the authorizer", async () => {
    const w = world({ stored: { visibility: "owner-only", createdAt: NOW } });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: true, visibility: "public" });
    expect(w.events).toEqual(["page public", "fact public"]);
  });

  test("a narrowing tells the authorizer first, then writes the page", async () => {
    const w = world();
    expect(await w.visibility.set(DID, "owner-only")).toEqual({ ok: true, visibility: "owner-only" });
    expect(w.events).toEqual(["fact owner-only", "page owner-only"]);
  });

  test("a narrowing the authorizer cannot take writes nothing", async () => {
    const w = world({ factFails: () => true });
    expect(await w.visibility.set(DID, "signed-in")).toEqual({ ok: false, reason: "authorization_unavailable" });
    expect(w.events).toEqual(["fact signed-in failed", "fact signed-in failed", "fact signed-in failed"]);
    expect(w.value()).toBeNull();
  });

  test("a narrowing whose write fails records the level the page still holds", async () => {
    const w = world({ saveFails: true });
    expect(await w.visibility.set(DID, "owner-only")).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(w.events).toEqual(["fact owner-only", "write failed", "fact public"]);
  });

  test("a narrowing whose answer was lost records the level the page holds", async () => {
    const w = world({ stored: { visibility: "public", createdAt: NOW }, landThenFail: true });
    expect(await w.visibility.set(DID, "owner-only")).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(w.events).toEqual(["fact owner-only", "page owner-only", "write failed", "fact owner-only"]);
    expect(readVisibility(w.value())).toBe("owner-only");
  });

  test("a narrowing that conflicts records the level the winning save left", async () => {
    const w = world({
      stored: { visibility: "public", createdAt: NOW },
      conflictWith: { visibility: "owner-only", createdAt: NOW },
    });
    expect(await w.visibility.set(DID, "signed-in")).toEqual({ ok: false, reason: "conflict" });
    expect(w.events).toEqual(["fact signed-in", "write conflict", "fact owner-only"]);
    expect(readVisibility(w.value())).toBe("owner-only");
  });

  test("a narrowing whose reread fails records the narrower of the two levels", async () => {
    const w = world({ stored: { visibility: "public", createdAt: NOW }, saveFails: true, rereadFails: true });
    expect(await w.visibility.set(DID, "signed-in")).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(w.events).toEqual(["fact signed-in", "write failed", "fact signed-in"]);
    expect(readVisibility(w.value())).toBe("public");
  });

  test("a widening the authorizer cannot take leaves the profile as narrow as it was, and says so", async () => {
    const w = world({ stored: { visibility: "owner-only", createdAt: NOW }, factFails: (level) => level === "public" });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: false, reason: "authorization_unavailable" });
    expect(w.events).toEqual(["page public", "fact public failed", "fact public failed", "fact public failed"]);
  });

  test("a level the authorizer refuses once is written again until it lands", async () => {
    const w = world({ factFailsTimes: 2 });
    expect(await w.visibility.set(DID, "signed-in")).toEqual({ ok: true, visibility: "signed-in" });
    expect(w.events).toEqual(["fact signed-in failed", "fact signed-in failed", "fact signed-in", "page signed-in"]);
  });

  test("a reconcile records the level the page record holds, whatever the authorizer had", async () => {
    const w = world({ stored: { visibility: "owner-only", createdAt: NOW } });
    expect(await w.visibility.sync(DID)).toBe(true);
    expect(w.events).toEqual(["fact owner-only"]);
    const down = world({ stored: { visibility: "owner-only", createdAt: NOW }, factFails: () => true });
    expect(await down.visibility.sync(DID)).toBe(false);
    const unread = world({ rereadFails: true });
    await unread.visibility.get(DID);
    expect(await unread.visibility.sync(DID)).toBe(false);
    expect(unread.events).toEqual([]);
  });

  test("a stored page another client broke still takes a new level, its other fields kept", async () => {
    const w = world({ stored: { cards: "x", visibility: "owner-only", createdAt: NOW } });
    expect(await w.visibility.set(DID, "public")).toEqual({ ok: true, visibility: "public" });
    expect(w.value()).toMatchObject({ cards: "x", visibility: "public" });
  });

  test("reading answers the page's level, and whether the member ever chose one", async () => {
    expect(await world({ stored: { visibility: "signed-in" } }).visibility.get(DID)).toEqual({
      ok: true,
      visibility: "signed-in",
      chosen: true,
    });
    expect(await world({ stored: { cards: [] } }).visibility.get(DID)).toEqual({
      ok: true,
      visibility: "public",
      chosen: false,
    });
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
