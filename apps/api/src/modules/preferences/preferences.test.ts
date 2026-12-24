import { describe, expect, test } from "bun:test";
import { readPreferences } from "../../shared/records/preferences.ts";
import { createPreferences, publishedPreferences, withPreferences } from "./preferences.ts";

/** Nobody else is writing. */
const alone = <T>(_did: unknown, work: () => Promise<T>) => work();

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
      readPreferences({ content: { sensitivePictures: { nudity: "show", porn: "hide", graphicMedia: "melt" } } })
        .sensitivePictures,
    ).toEqual({ nudity: "show", sexual: "blur", porn: "hide", graphicMedia: "blur" });
  });

  test("content from other sites waits for a click unless the member chose otherwise", () => {
    expect(readPreferences({ content: { externalContent: "never" } }).externalContent).toBe("never");
    expect(readPreferences({ content: { externalContent: "always" } }).externalContent).toBe("always");
    expect(readPreferences({ content: { externalContent: "sometimes" } }).externalContent).toBe("click");
  });

  test("what is not of its kind reads as the strictest choice, never as one that was not made", () => {
    const strict = {
      friendRequests: "nobody",
      followerCount: "only-me",
      publicFollows: false,
      publicFriends: false,
      externalContent: "never",
      sensitivePictures: { nudity: "hide", sexual: "hide", porn: "hide", graphicMedia: "hide" },
      searchSafeSearch: 2,
    } as const;
    for (const broken of [null, "x", 7, [], true]) {
      expect(readPreferences({ privacy: broken, content: broken, search: broken })).toMatchObject(strict);
      expect(
        readPreferences({
          privacy: { friendRequests: broken, followerCount: broken, publicFollows: "true", publicFriends: 1 },
          content: { externalContent: broken === "x" ? null : broken, sensitivePictures: broken },
          search: { safeSearch: broken },
        }),
      ).toMatchObject(strict);
    }
    for (const record of ["a record", 7, []]) expect(readPreferences(record)).toMatchObject(strict);
    expect(readPreferences({ content: { sensitivePictures: { nudity: 1 } } }).sensitivePictures).toMatchObject({
      nudity: "hide",
      porn: "blur",
    });
  });

  test("an unknown value reads as the narrowest choice", () => {
    expect(readPreferences({ privacy: { friendRequests: "aliens", followerCount: "world" } })).toMatchObject({
      friendRequests: "nobody",
      followerCount: "only-me",
    });
  });

  test("an edit keeps fields this version does not manage", () => {
    const written = withPreferences(
      { followerCount: "friends" },
      { appearance: { theme: "light", contrast: "more" }, privacy: { follows: "anyone" }, later: { keep: true } },
      "2026-12-02T00:00:00Z",
    );
    expect(written).toMatchObject({
      $type: "sh.unset.preferences",
      appearance: { theme: "light", contrast: "more" },
      privacy: { follows: "anyone", followerCount: "friends" },
      later: { keep: true },
      updatedAt: "2026-12-02T00:00:00Z",
    });
  });
});

describe("search preferences", () => {
  test("older records receive defaults while corrupt SafeSearch fails safely", () => {
    for (const record of [null, {}, { appearance: { theme: "dark" } }, { search: {} }])
      expect(readPreferences(record)).toMatchObject({
        searchCategory: "web",
        searchLanguage: "default",
        searchFreshness: "anytime",
        searchSafeSearch: 1,
      });
    for (const value of [-1, 3, 0.5, "0", null, false, {}])
      expect(readPreferences({ search: { safeSearch: value } }).searchSafeSearch).toBe(2);
    for (const value of [0, 1, 2] as const)
      expect(readPreferences({ search: { safeSearch: value } }).searchSafeSearch).toBe(value);
    expect(readPreferences({ search: { category: "maps", language: "en&x=1", freshness: "fortnight" } })).toMatchObject(
      { searchCategory: "web", searchLanguage: "default", searchFreshness: "anytime" },
    );
  });
  test("source defaults are empty and malformed legacy conflicts keep the disabled choice", () => {
    expect(readPreferences({})).toMatchObject({ searchEnabledEngines: [], searchDisabledEngines: [] });
    expect(
      readPreferences({
        search: {
          enabledEngines: ["brave", "source", "source", "bad,source", 7],
          disabledEngines: ["brave", "brave"],
        },
      }),
    ).toMatchObject({ searchEnabledEngines: ["source"], searchDisabledEngines: ["brave"] });
  });
  test("search and privacy edits preserve each other and unknown fields", () => {
    const old = {
      appearance: { theme: "dark" },
      future: { keep: true },
      privacy: { publicFriends: true },
      search: { category: "news", language: "fr", freshness: "year", safeSearch: 2 },
    };
    const privacy = withPreferences({ followerCount: "friends" }, old, "2026-12-05T00:00:00Z");
    expect(privacy).toMatchObject(old);
    const search = withPreferences({ searchSafeSearch: 0 }, privacy, "2026-12-05T01:00:00Z");
    expect(search).toMatchObject({
      ...old,
      privacy: { publicFriends: true, followerCount: "friends" },
      search: { ...old.search, safeSearch: 0 },
    });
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
        alone,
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
  await createPreferences(store, alone, () => "2026-12-05T00:00:00Z").edit(a, {
    searchSafeSearch: 0,
    searchLanguage: "fr",
  });
  const fresh = createPreferences(store, alone, () => "2026-12-05T01:00:00Z");
  expect(await fresh.get(a)).toMatchObject({ ok: true, preferences: { searchSafeSearch: 0, searchLanguage: "fr" } });
  expect(await fresh.get(b)).toMatchObject({
    ok: true,
    preferences: { searchSafeSearch: 1, searchLanguage: "default" },
  });
  expect(records.size).toBe(1);
});

describe("published preferences", () => {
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
    return { saved, preferences: createPreferences(store, alone, () => "2026-12-07T00:00:00Z") };
  };

  test("a public list left uncleared is not reported as saved", async () => {
    const { preferences } = memory();
    let published = 0;
    const failing = publishedPreferences(
      preferences,
      preferences,
      async () => {
        published++;
        return { ok: false, failure: "pds_unreachable" };
      },
      ahead,
    );
    expect(await failing.edit(did, { followerCount: "friends" })).toMatchObject({ ok: true });
    expect(published).toBe(0);
    expect(await failing.edit(did, { publicFriends: false })).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(await failing.edit(did, { reset: ["publicFollows"] })).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(published).toBe(2);
    const working = publishedPreferences(preferences, preferences, async () => ({ ok: true }), ahead);
    expect(await working.edit(did, { publicFollows: false })).toMatchObject({ ok: true });
  });

  test("a publish that fails on the member's sign-in says so", async () => {
    const { preferences } = memory();
    for (const [failure, reason] of [
      ["session_ended", "session_ended"],
      ["scope_missing", "scope_missing"],
      ["failed", "pds_unreachable"],
    ] as const) {
      const published = publishedPreferences(preferences, preferences, async () => ({ ok: false, failure }), ahead);
      expect(await published.edit(did, { publicFriends: true })).toEqual({ ok: false, reason });
    }
  });

  test("a turn that cannot be had fails the edit", async () => {
    const saved: unknown[] = [];
    const store = {
      load: async () => ({ ok: true as const, value: null, cid: null }),
      saveOver: async (_: unknown, record: unknown) => {
        saved.push(record);
        return { ok: true as const };
      },
    };
    const busy = createPreferences(
      store,
      () => Promise.reject(new Error("lock.timeout")),
      () => "2026-12-07T00:00:00Z",
    );
    expect(await busy.edit(did, { friendRequests: "nobody" })).toEqual({ ok: false, reason: "failed" });
    expect(saved).toHaveLength(0);
  });

  test("a list made private is taken down by a visit when this save is cut off, and none is asked for otherwise", async () => {
    const waiting = new Set<string>();
    const asking = async (who: string) => {
      waiting.add(who);
      return async () => void waiting.delete(who);
    };
    const { preferences } = memory();
    const save = (publish: Parameters<typeof publishedPreferences>[2], edit: Parameters<typeof preferences.edit>[1]) =>
      publishedPreferences(preferences, preferences, publish, asking)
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
    const { preferences, saved } = memory({
      appearance: { theme: "x".repeat(33) },
      privacy: { follows: "anyone" },
    });
    expect(await preferences.edit(did, { friendRequests: "nobody" })).toMatchObject({
      ok: true,
      preferences: { friendRequests: "nobody" },
    });
    expect(saved[0]).toMatchObject({ privacy: { friendRequests: "nobody", follows: "anyone" } });
    expect(saved[0]).not.toHaveProperty("appearance");
  });

  test("a kept value the lexicon refuses goes on meaning what it was read as", async () => {
    const { preferences, saved } = memory({ search: { safeSearch: 7 }, privacy: { friendRequests: 5 } });
    expect(await preferences.edit(did, { publicFriends: false })).toMatchObject({
      ok: true,
      preferences: { searchSafeSearch: 2, friendRequests: "nobody" },
    });
    expect(saved[0]).toMatchObject({ search: { safeSearch: 2 }, privacy: { friendRequests: "nobody" } });
  });

  test("a word longer than the lexicon allows is no unknown word but a broken one", () => {
    const long = "x".repeat(33);
    const labels = { nudity: long, sexual: "later" };
    const read = readPreferences({ content: { externalContent: long, sensitivePictures: labels } });
    expect(read.externalContent).toBe("never");
    expect(read.sensitivePictures).toMatchObject({ nudity: "hide", sexual: "blur" });
  });

  test("an unrelated save keeps muted words as they were written, also more than the lexicon allows", async () => {
    for (const mutedWords of [
      [{ value: "spoiler" }, {}],
      Array.from({ length: 1001 }, (_, n) => ({ value: `w${n}` })),
    ]) {
      const { preferences, saved } = memory({ content: { mutedWords } });
      expect(await preferences.edit(did, { externalContent: "never" })).toMatchObject({ ok: true });
      expect(saved[0]).toMatchObject({ content: { mutedWords, externalContent: "never" } });
    }
  });

  test("an unrelated save leaves broken choices as strict as they were read", async () => {
    for (const broken of [
      { privacy: "x", content: 7, search: [] },
      {
        privacy: { friendRequests: [] },
        content: { externalContent: 1, sensitivePictures: "x" },
        search: { safeSearch: {} },
      },
      { content: { sensitivePictures: { nudity: 1 } } },
    ]) {
      const before = readPreferences(broken);
      const { preferences, saved } = memory(broken);
      expect(await preferences.edit(did, { searchCategory: "news" })).toMatchObject({ ok: true });
      expect(readPreferences(saved[0])).toEqual({ ...before, searchCategory: "news" });
    }
  });

  test("a save that sets and resets the same choice is refused, whatever part of it", async () => {
    const { preferences, saved } = memory({ content: { sensitivePictures: { nudity: "hide" } } });
    for (const edit of [
      { sensitivePictures: { porn: "show" }, reset: ["sensitivePictures"] },
      { searchCategory: "news", reset: ["searchLanguage", "searchCategory"] },
    ] as const)
      expect(await preferences.edit(did, edit)).toEqual({ ok: false, reason: "invalid_request" });
    expect(saved).toHaveLength(0);
  });

  test("an engine name over the lexicon's 100 bytes is not kept", async () => {
    const { preferences, saved } = memory({ search: { disabledEngines: ["検".repeat(40), "brave"] } });
    expect(await preferences.edit(did, { publicFriends: false })).toMatchObject({
      ok: true,
      preferences: { publicFriends: false, searchDisabledEngines: ["brave"] },
    });
    expect(saved[0]).toMatchObject({ search: { disabledEngines: ["brave"] } });
  });
});

describe("a save and what the record says by then", () => {
  const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as never;
  const holding = (value: unknown) => {
    const at = { value };
    const store = {
      load: async () => ({ ok: true as const, value: at.value, cid: null }),
      saveOver: async (_: unknown, record: unknown) => {
        at.value = record;
        return { ok: true as const };
      },
    };
    const preferences = createPreferences(store, alone, () => "2026-12-23T00:00:00Z");
    return { at, edit: (...asked: Parameters<typeof preferences.edit>) => preferences.edit(...asked) };
  };

  test("a choice changed since the page was shown stays, and the save is a conflict", async () => {
    const { at, edit } = holding({ privacy: { followerCount: "friends" } });
    const stale = { followerCount: "public", was: { followerCount: "only-me" } } as const;
    expect(await edit(did, stale)).toEqual({ ok: false, reason: "conflict" });
    expect(at.value).toEqual({ privacy: { followerCount: "friends" } });
    expect(await edit(did, { ...stale, was: { followerCount: "friends" } })).toMatchObject({ ok: true });
  });

  test("another choice changed since then does not stand in the way", async () => {
    const { at, edit } = holding({
      privacy: { friendRequests: "nobody" },
      content: { sensitivePictures: { nudity: "show" } },
    });
    const was = { followerCount: "only-me", friendRequests: "anyone", sensitivePictures: { porn: "blur" } } as const;
    const saved = await edit(did, { followerCount: "public", sensitivePictures: { porn: "hide" }, was });
    expect(saved).toMatchObject({ ok: true });
    expect(at.value).toMatchObject({
      privacy: { friendRequests: "nobody", followerCount: "public" },
      content: { sensitivePictures: { nudity: "show", porn: "hide" } },
    });
  });

  test("a picture label changed since then is a conflict for that label alone", async () => {
    const { edit } = holding({ content: { sensitivePictures: { nudity: "show" } } });
    const save = (label: "nudity" | "porn") =>
      edit(did, { sensitivePictures: { [label]: "hide" }, was: { sensitivePictures: { [label]: "blur" } } });
    expect(await save("nudity")).toEqual({ ok: false, reason: "conflict" });
    expect(await save("porn")).toMatchObject({ ok: true });
  });

  test("what someone else already chose the same is no conflict", async () => {
    const { edit } = holding({ search: { category: "news" } });
    expect(await edit(did, { searchCategory: "news", was: { searchCategory: "web" } })).toMatchObject({ ok: true });
  });

  test("a choice that equals the default is kept, and a reset takes it away", async () => {
    const { at, edit } = holding(null);
    await edit(did, { searchCategory: "web", followerCount: "only-me" });
    expect(at.value).toMatchObject({ search: { category: "web" }, privacy: { followerCount: "only-me" } });
    await edit(did, { reset: ["searchCategory"], was: { searchCategory: "web" } });
    expect(at.value).toEqual({
      $type: "sh.unset.preferences",
      privacy: { followerCount: "only-me" },
      updatedAt: "2026-12-23T00:00:00Z",
    });
  });

  test("a reset of a choice made since the page was shown is a conflict", async () => {
    const { edit } = holding({ search: { safeSearch: 2 } });
    expect(await edit(did, { reset: ["searchSafeSearch"], was: { searchSafeSearch: 0 } })).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  test("the notification choices stay as they were written, whatever this version makes of them", async () => {
    const notifications = { sources: [{ source: "people", show: false }, { source: 7 }, "later"], sound: 1 };
    const { at, edit } = holding({ notifications });
    expect(await edit(did, { publicFriends: true })).toMatchObject({ ok: true });
    expect(at.value).toMatchObject({ notifications, privacy: { publicFriends: true } });
  });
});
