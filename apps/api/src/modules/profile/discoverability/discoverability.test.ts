// The Search and AI rules: parsing and limits, what the public page publishes, and the listing's caps and filters.
import { describe, expect, test } from "bun:test";
import type { Did, Handle } from "../../../shared/identity/index.ts";
import {
  createDiscoverability,
  DISCOVERABILITY_OFF,
  isAllOff,
  LISTING_CAPS,
  parseDiscoverability,
  searchPresence,
} from "./discoverability.ts";

const OFF = { searchEngines: false, aiSearch: false };

describe("parseDiscoverability", () => {
  test("texts are trimmed and absent or blank is none", () => {
    expect(parseDiscoverability({ ...OFF, title: "  Ada ", description: " " })).toEqual({
      ok: true,
      value: { ...OFF, title: "Ada", description: "" },
    });
    expect(parseDiscoverability(OFF)).toEqual({ ok: true, value: DISCOVERABILITY_OFF });
  });

  test("lengths count code points, as Postgres char_length does", () => {
    expect(parseDiscoverability({ ...OFF, title: "😀".repeat(70) }).ok).toBe(true);
    expect(parseDiscoverability({ ...OFF, title: "😀".repeat(71) })).toMatchObject({
      ok: false,
      field: "title",
      code: "text_too_long",
    });
    expect(parseDiscoverability({ ...OFF, description: "é".repeat(200) }).ok).toBe(true);
    expect(parseDiscoverability({ ...OFF, description: "é".repeat(201) })).toMatchObject({
      field: "description",
      code: "text_too_long",
    });
  });

  test("control characters, lone surrogates and, in a title, invisible or bidirectional ones are refused", () => {
    for (const title of ["a\nb", "a\u0000", "a\u0085", "\uD800", "a​b", "a‮b"])
      expect(parseDiscoverability({ ...OFF, title })).toMatchObject({ field: "title", code: "text_invalid" });
    expect(parseDiscoverability({ ...OFF, description: "tab\there" })).toMatchObject({ code: "text_invalid" });
    // Joiners stay: emoji sequences and several scripts need them.
    expect(parseDiscoverability({ ...OFF, title: "👩‍💻 Ada" }).ok).toBe(true);
  });

  test("all off means both switches off and no texts", () => {
    expect(isAllOff(DISCOVERABILITY_OFF)).toBe(true);
    expect(isAllOff({ ...DISCOVERABILITY_OFF, title: "kept" })).toBe(false);
    expect(isAllOff({ ...DISCOVERABILITY_OFF, aiSearch: true })).toBe(false);
  });
});

describe("searchPresence", () => {
  const CHOSEN = { searchEngines: true, aiSearch: true, title: "T", description: "D" };
  test("only a public page counts", () => {
    expect(searchPresence("public", CHOSEN)).toEqual({ indexable: true, title: "T", description: "D" });
    expect(searchPresence("signed-in", CHOSEN)).toEqual({ indexable: false });
    expect(searchPresence("owner-only", CHOSEN)).toEqual({ indexable: false });
  });
  test("the override waits for an opt-in, and AI search alone does not index", () => {
    expect(searchPresence("public", { ...CHOSEN, searchEngines: false, aiSearch: false })).toEqual({
      indexable: false,
    });
    expect(searchPresence("public", { ...CHOSEN, searchEngines: false })).toEqual({
      indexable: false,
      title: "T",
      description: "D",
    });
  });
});

describe("listed", () => {
  const everyone = async (dids: readonly Did[]) => new Set(dids);

  test("a public page a visitor may not read, or whose permission is unknown, is left out", async () => {
    const dids = Array.from({ length: 20 }, (_, i) => `did:plc:${String(i).padStart(24, "a")}` as Did);
    const operations = createDiscoverability({
      store: { get: async () => DISCOVERABILITY_OFF, save: async () => undefined, optedIn: async () => dids },
      pageVisibility: async (did) => (did === dids[0] ? "signed-in" : "public"),
      hasProfile: async () => "yes",
      openToVisitors: async (group) => new Set(group.filter((did) => did !== dids[1] && did !== dids[17])),
      handleOf: async () => ({ status: "invalid" }),
    });
    const listed = (await operations.listed("search-engines")).map(({ did }) => did);
    expect(listed).toEqual(dids.filter((_, i) => ![0, 1, 17].includes(i)));
  });

  test("a public page without a profile, or whose profile cannot be read now, is left out, and no other is asked for one", async () => {
    const [none, unknown, closed, held] = ["a", "b", "c", "d"].map((letter) => `did:plc:${letter.repeat(24)}` as Did);
    const profiles = new Map([
      [none, "no"],
      [unknown, "unknown"],
      [held, "yes"],
    ] as const);
    const asked: Did[] = [];
    const operations = createDiscoverability({
      store: {
        get: async () => DISCOVERABILITY_OFF,
        save: async () => undefined,
        optedIn: async () => [none, unknown, closed, held] as Did[],
      },
      pageVisibility: async (did) => (did === closed ? "signed-in" : "public"),
      hasProfile: async (did) => {
        asked.push(did);
        return profiles.get(did) ?? "yes";
      },
      openToVisitors: everyone,
      handleOf: async () => ({ status: "invalid" }),
    });
    expect(await operations.listed("search-engines")).toEqual([{ did: held as Did }]);
    expect(asked).not.toContain(closed as Did);
  });

  test("asks the store for at most each listing's cap", async () => {
    const asked: [string, number][] = [];
    const operations = createDiscoverability({
      store: {
        get: async () => DISCOVERABILITY_OFF,
        save: async () => undefined,
        optedIn: async (kind, limit) => {
          asked.push([kind, limit]);
          return [];
        },
      },
      pageVisibility: async () => "public",
      hasProfile: async () => "yes",
      openToVisitors: everyone,
      handleOf: async () => ({ status: "invalid" }),
    });
    await operations.listed("search-engines");
    await operations.listed("ai-search");
    expect(asked).toEqual([
      ["search-engines", 50_000],
      ["ai-search", 10_000],
    ]);
    expect(LISTING_CAPS).toEqual({ "search-engines": 50_000, "ai-search": 10_000 });
  });

  test("checks every member, in groups, keeping the store's order", async () => {
    const dids = Array.from({ length: 40 }, (_, i) => `did:plc:${String(i).padStart(24, "a")}` as Did);
    let inFlight = 0;
    let most = 0;
    const operations = createDiscoverability({
      store: { get: async () => DISCOVERABILITY_OFF, save: async () => undefined, optedIn: async () => dids },
      pageVisibility: async (did) => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return (["public", "signed-in", "public", "owner-only"] as const)[dids.indexOf(did) % 4];
      },
      hasProfile: async () => "yes",
      openToVisitors: everyone,
      handleOf: async () => ({ status: "invalid" }),
    });
    const result = await operations.listed("ai-search");
    expect(result).toEqual(dids.filter((_, i) => i % 2 === 0).map((did) => ({ did })));
    expect(most).toBeLessThanOrEqual(16);
  });

  test("a member whose repo or handle cannot be read now is left out, and the others stay", async () => {
    const down = `did:plc:${"a".repeat(24)}` as Did;
    const unchecked = `did:plc:${"b".repeat(24)}` as Did;
    const verified = `did:plc:${"c".repeat(24)}` as Did;
    const operations = createDiscoverability({
      store: {
        get: async () => DISCOVERABILITY_OFF,
        save: async () => undefined,
        optedIn: async () => [down, unchecked, verified],
      },
      pageVisibility: async (did) => (did === down ? undefined : "public"),
      hasProfile: async () => "yes",
      openToVisitors: everyone,
      handleOf: async (did) =>
        did === unchecked ? { status: "unavailable" } : { status: "verified", handle: "someone.example" as Handle },
    });
    expect(await operations.listed("search-engines")).toEqual([{ did: verified, handle: "someone.example" }]);
  });

  test("a member whose handle was last known stays listed, by DID", async () => {
    const did = `did:plc:${"a".repeat(24)}` as Did;
    const operations = createDiscoverability({
      store: { get: async () => DISCOVERABILITY_OFF, save: async () => undefined, optedIn: async () => [did] },
      pageVisibility: async () => "public",
      hasProfile: async () => "yes",
      openToVisitors: everyone,
      handleOf: async () => ({ status: "last_known", handle: "someone.example" as Handle }),
    });
    expect(await operations.listed("search-engines")).toEqual([{ did }]);
  });
});
