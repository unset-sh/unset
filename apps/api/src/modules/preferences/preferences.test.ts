import { describe, expect, test } from "bun:test";
import { readPreferences } from "../../shared/records/preferences.ts";
import { createPreferences, lockedPreferences, withPreferences } from "./preferences.ts";

describe("preferences", () => {
  test("no record means friend requests from anyone, the count for the member alone, nothing public", () => {
    expect(readPreferences(null)).toEqual({
      friendRequests: "anyone",
      followerCount: "only-me",
      publicFollows: false,
      publicFriends: false,
      searchCategory: "web",
      searchEnabledEngines: [],
      searchDisabledEngines: [],
      searchLanguage: "default",
      searchFreshness: "anytime",
      searchSafeSearch: 1,
      externalContent: "click",
      sensitivePictures: { nudity: "blur", sexual: "blur", porn: "blur", graphicMedia: "blur" },
    });
  });

  test("a labelled picture is blurred unless the member chose to show or hide it", () => {
    expect(
      readPreferences({ sensitivePictures: { nudity: "show", porn: "hide", graphicMedia: "melt" } }).sensitivePictures,
    ).toEqual({ nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" });
    expect(readPreferences({ sensitivePictures: "show" }).sensitivePictures.nudity).toBe("blur");
  });

  test("content from other sites waits for a click unless the member chose otherwise", () => {
    expect(readPreferences({ externalContent: "never" }).externalContent).toBe("never");
    expect(readPreferences({ externalContent: "always" }).externalContent).toBe("always");
    expect(readPreferences({ externalContent: "sometimes" }).externalContent).toBe("click");
  });

  test("an unknown value reads as the narrowest choice", () => {
    expect(readPreferences({ friendRequests: "aliens", followerCount: "world" })).toMatchObject({
      friendRequests: "nobody",
      followerCount: "only-me",
    });
  });

  test("an edit keeps fields this version does not manage", () => {
    const written = withPreferences(
      { followerCount: "friends" },
      { theme: "light", follows: "anyone" },
      "2026-12-02T00:00:00Z",
    );
    expect(written).toMatchObject({
      $type: "sh.unset.actor.preferences",
      theme: "light",
      follows: "anyone",
      followerCount: "friends",
      updatedAt: "2026-12-02T00:00:00Z",
    });
  });
});

describe("search preferences", () => {
  test("older records receive defaults while corrupt SafeSearch fails safely", () => {
    for (const record of [null, {}, { theme: "dark" }, [], "bad record"])
      expect(readPreferences(record)).toMatchObject({
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
      });
    for (const value of [-1, 3, 0.5, "0", null, false, {}])
      expect(readPreferences({ searchSafeSearch: value }).searchSafeSearch).toBe(2);
    for (const value of [0, 1, 2] as const)
      expect(readPreferences({ searchSafeSearch: value }).searchSafeSearch).toBe(value);
    expect(
      readPreferences({ searchCategory: "maps", searchLanguage: "en&x=1", searchFreshness: "fortnight" }),
    ).toMatchObject({ searchCategory: "web", searchLanguage: "default", searchFreshness: "anytime" });
  });
  test("source defaults are empty and malformed legacy conflicts keep the disabled choice", () => {
    expect(readPreferences({})).toMatchObject({ searchEnabledEngines: [], searchDisabledEngines: [] });
    expect(
      readPreferences({
        searchEnabledEngines: ["brave", "source", "source", "bad,source", 7],
        searchDisabledEngines: ["brave", "brave"],
      }),
    ).toMatchObject({ searchEnabledEngines: ["source"], searchDisabledEngines: ["brave"] });
  });
  test("search and privacy edits preserve each other and unknown fields", () => {
    const old = {
      theme: "dark",
      future: { keep: true },
      publicFriends: true,
      searchCategory: "news",
      searchLanguage: "fr",
      searchFreshness: "year",
      searchSafeSearch: 2,
    };
    const privacy = withPreferences({ followerCount: "friends" }, old, "2026-12-05T00:00:00Z");
    expect(privacy).toMatchObject(old);
    const search = withPreferences({ searchSafeSearch: 0 }, privacy, "2026-12-05T01:00:00Z");
    expect(search).toMatchObject({ ...old, followerCount: "friends", searchSafeSearch: 0 });
  });
  test("store failures remain explicit and failed loads never write", async () => {
    let writes = 0;
    for (const failure of ["session_ended", "scope_missing", "pds_unreachable"] as const) {
      const preferences = createPreferences(
        {
          load: async () => ({ ok: false, failure }),
          saveOver: async () => {
            writes++;
            return { ok: true };
          },
        },
        () => "2026-12-05T00:00:00Z",
      );
      expect(await preferences.edit("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as never, { searchSafeSearch: 0 })).toEqual({
        ok: false,
        reason: failure,
      });
    }
    expect(writes).toBe(0);
  });
});

test("private defaults persist per member across fresh service instances", async () => {
  const records = new Map<string, unknown>();
  const store = {
    load: async (did: string) => ({ ok: true as const, value: records.get(did) ?? null, cid: null }),
    saveOver: async (did: string, record: unknown) => {
      records.set(did, record);
      return { ok: true as const };
    },
  };
  const a = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as never;
  const b = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as never;
  await createPreferences(store, () => "2026-12-05T00:00:00Z").edit(a, { searchSafeSearch: 0, searchLanguage: "fr" });
  const fresh = createPreferences(store, () => "2026-12-05T01:00:00Z");
  expect(await fresh.get(a)).toMatchObject({ ok: true, preferences: { searchSafeSearch: 0, searchLanguage: "fr" } });
  expect(await fresh.get(b)).toMatchObject({
    ok: true,
    preferences: { searchSafeSearch: 1, searchLanguage: "default" },
  });
  expect(records.size).toBe(1);
});

describe("locked preferences", () => {
  const ahead = async () => async () => undefined;
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as never;
  const memory = (value: unknown = null) => {
    const saved: unknown[] = [];
    const store = {
      load: async () => ({ ok: true as const, value, cid: null }),
      saveOver: async (_: unknown, record: unknown) => {
        saved.push(record);
        return { ok: true as const };
      },
    };
    return { saved, preferences: createPreferences(store, () => "2026-12-07T00:00:00Z") };
  };

  test("edits run under the lock, and a public list left uncleared is not reported as saved", async () => {
    const { preferences } = memory();
    let locked = 0;
    let published = 0;
    const serialize = async <T>(_: unknown, fn: () => Promise<T>) => {
      locked++;
      return fn();
    };
    const failing = lockedPreferences(
      preferences,
      serialize,
      async () => {
        published++;
        return { ok: false, failure: "pds_unreachable" };
      },
      ahead,
    );
    expect(await failing.edit(did, { followerCount: "friends" })).toMatchObject({ ok: true });
    expect(published).toBe(0);
    expect(await failing.edit(did, { publicFriends: false })).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(published).toBe(1);
    expect(locked).toBe(2);
    const working = lockedPreferences(preferences, serialize, async () => ({ ok: true }), ahead);
    expect(await working.edit(did, { publicFollows: false })).toMatchObject({ ok: true });
  });

  test("a publish that fails on the member's sign-in says so", async () => {
    const { preferences } = memory();
    const serialize = async <T>(_: unknown, fn: () => Promise<T>) => fn();
    for (const [failure, reason] of [
      ["session_ended", "session_ended"],
      ["scope_missing", "scope_missing"],
      ["failed", "pds_unreachable"],
    ] as const) {
      const locked = lockedPreferences(preferences, serialize, async () => ({ ok: false, failure }), ahead);
      expect(await locked.edit(did, { publicFriends: true })).toEqual({ ok: false, reason });
    }
  });

  test("a lock that cannot be taken fails the edit", async () => {
    const { preferences, saved } = memory();
    const locked = lockedPreferences(
      preferences,
      async () => {
        throw new Error("lock.timeout");
      },
      async () => ({ ok: true }),
      ahead,
    );
    expect(await locked.edit(did, { friendRequests: "nobody" })).toEqual({ ok: false, reason: "failed" });
    expect(saved).toHaveLength(0);
  });

  test("a list made private is taken down by a visit when this save is cut off, and none is asked for otherwise", async () => {
    const serialize = async <T>(_: unknown, fn: () => Promise<T>) => fn();
    const waiting = new Set<string>();
    const asking = async (who: string) => {
      waiting.add(who);
      return async () => void waiting.delete(who);
    };
    const { preferences } = memory();
    const save = (publish: Parameters<typeof lockedPreferences>[2], edit: Parameters<typeof preferences.edit>[1]) =>
      lockedPreferences(preferences, serialize, publish, asking)
        .edit(did, edit)
        .catch(() => undefined);
    await save(async () => ({ ok: true }), { publicFriends: false });
    await save(() => Promise.reject(new Error("unused")), { friendRequests: "nobody" });
    expect([...waiting]).toEqual([]);
    await save(() => Promise.reject(new Error("killed")), { publicFriends: false });
    expect([...waiting]).toEqual([did]);
  });

  test("an edit the lexicon refuses is not written", async () => {
    const { preferences, saved } = memory();
    expect(await preferences.edit(did, { searchEnabledEngines: ["検".repeat(40)] })).toEqual({
      ok: false,
      reason: "invalid_request",
    });
    expect(saved).toHaveLength(0);
  });

  test("kept fields the lexicon refuses are dropped, not a reason to refuse the edit", async () => {
    const { preferences, saved } = memory({ theme: "x".repeat(33), mutedWords: [{}], follows: "anyone" });
    expect(await preferences.edit(did, { friendRequests: "nobody" })).toMatchObject({
      ok: true,
      preferences: { friendRequests: "nobody" },
    });
    expect(saved[0]).toMatchObject({ friendRequests: "nobody", follows: "anyone" });
    expect(saved[0]).not.toHaveProperty("theme");
    expect(saved[0]).not.toHaveProperty("mutedWords");
  });

  test("an engine name over the lexicon's 100 bytes is not kept", async () => {
    const { preferences, saved } = memory({ searchDisabledEngines: ["検".repeat(40), "brave"] });
    expect(await preferences.edit(did, { publicFriends: false })).toMatchObject({
      ok: true,
      preferences: { publicFriends: false, searchDisabledEngines: ["brave"] },
    });
    expect(saved[0]).toMatchObject({ searchDisabledEngines: ["brave"] });
  });
});
