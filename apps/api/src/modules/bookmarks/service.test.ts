// Community bookmarks over a member's own records held in memory: the store below answers, fails and loses answers as
// the member's PDS does (wiring/bookmarks.check.ts asks a real one the same).
import { describe, expect, test } from "bun:test";
import { community } from "@unset-sh/lexicons/community";
import type { Did } from "../../shared/identity/index.ts";
import { COMMUNITY_BOOKMARK, createBookmarks, RECORD_LIMIT } from "./service.ts";
import { parseTarget, type Target } from "./targets.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const YOU = "did:plc:dddddddddddddddddddddddd" as Did;
const card = (rkey: string) => target(`at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.card/${rkey}`);
const KEY = "3lzy2ji4nxx2k";
const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString();
/** A TID for each number. */
const tid = (n: number) =>
  `3mzz${String(n)
    .padStart(9, "0")
    .replaceAll(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`;

function target(uri: string): Target {
  const parsed = parseTarget(uri);
  if (parsed === null) throw new Error(`not a target: ${uri}`);
  return parsed;
}

function world(limited: "within" | "over" | "unavailable" = "within") {
  const records = new Map<string, unknown>();
  const cidOf = (value: unknown) => JSON.stringify(value);
  const at = (did: Did, collection: string, rkey: string) => `${did} ${collection} ${rkey}`;
  const away = { ok: false as const, failure: "pds_unreachable" as const };
  const late: (() => void)[] = [];
  let [clock, keys, down, answersLost, removals] = [0, 0, false, false, Number.POSITIVE_INFINITY];
  let beforeRemoval = () => {};
  const queues = new Map<Did, Promise<unknown>>();
  const bookmarks = createBookmarks({
    own: {
      list: async (did, collection) =>
        down
          ? away
          : {
              ok: true,
              value: [...records]
                .filter(([key]) => key.startsWith(at(did, collection, "")))
                .map(([key, value]) => ({ rkey: key.split(" ")[2] ?? "", cid: cidOf(value), value })),
            },
      put: async (did, collection, rkey, record) => {
        await Bun.sleep(0);
        if (down) return away;
        const land = () => void records.set(at(did, collection, rkey), record);
        if (answersLost) {
          late.push(land);
          return away;
        }
        land();
        return { ok: true, value: cidOf(record) };
      },
      removeVersion: async (did, collection, rkey, cid) => {
        if (down || removals <= 0) return away;
        beforeRemoval();
        removals -= 1;
        const key = at(did, collection, rkey);
        if (records.has(key) && cidOf(records.get(key)) !== cid) return { ok: true, value: "changed" };
        records.delete(key);
        return { ok: true, value: "removed" };
      },
    },
    now: () => new Date(Date.UTC(2026, 5, 1, 0, 0, clock++)).toISOString(),
    newKey: () => tid(keys++),
    recordKeyAt: (at, clockId) => `${at}-${clockId}`,
    pluginLimit: async () => limited,
    serialize: (did, work) => {
      const next = (queues.get(did) ?? Promise.resolve()).then(work, work);
      queues.set(did, next);
      return next;
    },
  });
  /** The records of `uri` as the member is shown them. */
  const seen = async (uri: string, did = ME) => {
    const found = await bookmarks.matching(did, (saved) => saved.uri === uri);
    if (!found.ok) throw new Error(found.failure);
    return found.value.flatMap((bookmark) => bookmark.records);
  };
  return {
    bookmarks,
    records,
    seen,
    /** A record as another app may have left it. */
    held: (rkey: string, subject: string, createdAt: string, did = ME) =>
      records.set(at(did, COMMUNITY_BOOKMARK, rkey), { $type: COMMUNITY_BOOKMARK, subject, createdAt }),
    keysOf: (did = ME) =>
      [...records.keys()].filter((key) => key.startsWith(`${did} `)).map((key) => key.split(" ")[2] ?? ""),
    goDown: () => (down = true),
    loseAnswers: (on: boolean) => (answersLost = on),
    landLate: () => {
      for (const land of late.splice(0)) land();
    },
    /** What another app does between the read and each removal. */
    onRemoval: (does: () => void) => (beforeRemoval = does),
    removeOnly: (count: number) => (removals = count),
  };
}

const always = async () => true;
const versions = (...keys: string[]) => keys.map((key) => ({ key, version: expect.any(String) as string }));

describe("save", () => {
  test("writes the community's record and nothing about the target but its address", async () => {
    const { bookmarks, records } = world();
    const saved = await bookmarks.save(ME, card("a"), KEY);
    expect(saved).toEqual({
      ok: true,
      value: {
        key: KEY,
        target: card("a"),
        createdAt: "2026-06-01T00:00:00.000Z",
        records: [{ key: KEY, version: expect.any(String) as string }],
      },
    });
    const record = records.get(`${ME} ${COMMUNITY_BOOKMARK} ${KEY}`);
    expect(record).toEqual({
      $type: "community.lexicon.bookmarks.bookmark",
      subject: card("a").uri,
      createdAt: "2026-06-01T00:00:00.000Z",
    });
    expect(community.lexicon.bookmarks.bookmark.$safeParse(record).success).toBe(true);
  });

  test("takes every kind of address the community's schema calls a uri", async () => {
    const { bookmarks, records } = world();
    const space =
      "at:space/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.space.friends/self/did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.card/a";
    for (const uri of [space, "https://example.com/a?b#c"])
      expect((await bookmarks.save(ME, target(uri))).ok, uri).toBe(true);
    for (const record of records.values())
      expect(community.lexicon.bookmarks.bookmark.$safeParse(record).success).toBe(true);
  });

  test("keeps one bookmark of a target, also when two saves run together", async () => {
    const { bookmarks, keysOf } = world();
    const [first, second] = await Promise.all([bookmarks.save(ME, card("a")), bookmarks.save(ME, card("a"))]);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(keysOf()).toHaveLength(1);
  });

  test("sent again under its key after its answer was lost, keeps one record when the first lands late", async () => {
    const { bookmarks, keysOf, loseAnswers, landLate } = world();
    loseAnswers(true);
    expect(await bookmarks.save(ME, card("a"), KEY)).toEqual({ ok: false, failure: "pds_unreachable" });
    loseAnswers(false);
    expect((await bookmarks.save(ME, card("a"), KEY)).ok).toBe(true);
    landLate();
    expect(keysOf()).toEqual([KEY]);
  });

  test("without a key of its own, such a save leaves two records, still shown as one", async () => {
    const { bookmarks, keysOf, loseAnswers, landLate } = world();
    loseAnswers(true);
    await bookmarks.save(ME, card("a"));
    loseAnswers(false);
    await bookmarks.save(ME, card("a"));
    landLate();
    expect(keysOf()).toHaveLength(2);
    expect(await bookmarks.list(ME, 30)).toMatchObject({ ok: true, value: { bookmarks: [{ target: card("a") }] } });
  });

  test("never writes over the bookmark of another target", async () => {
    const { bookmarks, keysOf } = world();
    await bookmarks.save(ME, card("a"), KEY);
    const second = await bookmarks.save(ME, card("b"), KEY);
    expect(second).toMatchObject({ ok: true, value: { target: card("b") } });
    expect(keysOf()).toHaveLength(2);
    expect(await bookmarks.matching(ME, () => true)).toMatchObject({
      ok: true,
      value: [{ target: card("b") }, { target: card("a") }],
    });
  });

  test("refuses a key that is not a TID", async () => {
    const { bookmarks, keysOf } = world();
    for (const key of ["", "self", "../x", "abcdefghijklmnopqrstuvwxyz234567", KEY.toUpperCase()])
      expect(await bookmarks.save(ME, card("a"), key)).toEqual({ ok: false, failure: "invalid" });
    expect(keysOf()).toEqual([]);
  });

  test("past the most records a member keeps, refuses a new target and still answers a saved one", async () => {
    const { bookmarks, held } = world();
    for (let n = 0; n < RECORD_LIMIT; n++) held(tid(n), card(`c${n}`).uri, day(1));
    expect(await bookmarks.save(ME, card("new"))).toEqual({ ok: false, failure: "bookmarks_full" });
    expect(await bookmarks.save(ME, card("c7"))).toMatchObject({ ok: true, value: { key: tid(7) } });
  });

  test("fails, and claims nothing, when the member's records cannot be read", async () => {
    const { bookmarks, goDown } = world();
    goDown();
    const away = { ok: false, failure: "pds_unreachable" } as const;
    expect(await bookmarks.save(ME, card("a"))).toEqual(away);
    expect(await bookmarks.unsave(ME, [{ key: KEY, version: "v" }])).toEqual(away);
    expect(await bookmarks.list(ME, 30)).toEqual(away);
    expect(await bookmarks.matching(ME, () => true)).toEqual(away);
  });
});

describe("unsave", () => {
  test("removes every record the member was shown, and no other target's or member's", async () => {
    const { bookmarks, held, keysOf, seen } = world();
    held(tid(1), card("a").uri, day(1));
    held(tid(2), card("a").uri, day(2));
    held(tid(3), card("b").uri, day(3));
    held(tid(4), card("a").uri, day(4), YOU);
    const shown = await seen(card("a").uri);
    expect(shown.map(({ key }) => key)).toEqual([tid(1), tid(2)]);
    expect(await bookmarks.unsave(ME, shown)).toEqual({ ok: true, value: undefined });
    expect(keysOf()).toEqual([tid(3)]);
    expect(keysOf(YOU)).toEqual([tid(4)]);
    // Again, with nothing left.
    expect(await bookmarks.unsave(ME, shown)).toEqual({ ok: true, value: undefined });
  });

  test("sent again late, leaves the bookmark saved since, also one saved under the same key", async () => {
    for (const [again, answer] of [
      [tid(9), { ok: true, value: undefined }],
      [KEY, { ok: false, failure: "changed" }],
    ] as const) {
      const { bookmarks, keysOf, seen } = world();
      await bookmarks.save(ME, card("a"), KEY);
      const shown = await seen(card("a").uri);
      expect((await bookmarks.unsave(ME, shown)).ok).toBe(true);
      await bookmarks.save(ME, card("a"), again);
      expect(await bookmarks.unsave(ME, shown)).toEqual(answer);
      expect(keysOf()).toEqual([again]);
    }
  });

  test("leaves a record of the address the member was not shown", async () => {
    const { bookmarks, held, keysOf, seen } = world();
    held(tid(1), card("a").uri, day(1));
    const shown = await seen(card("a").uri);
    held(tid(2), card("a").uri, day(2));
    expect((await bookmarks.unsave(ME, shown)).ok).toBe(true);
    expect(keysOf()).toEqual([tid(2)]);
  });

  test("takes what a save answered", async () => {
    const { bookmarks, keysOf } = world();
    const saved = await bookmarks.save(ME, card("a"), KEY);
    expect(await bookmarks.unsave(ME, saved.ok ? saved.value.records : [])).toEqual({ ok: true, value: undefined });
    expect(keysOf()).toEqual([]);
  });

  test("stopped halfway says so, still shows the target as saved, and finishes when asked again", async () => {
    const { bookmarks, held, keysOf, removeOnly, seen } = world();
    held(tid(1), card("a").uri, day(1));
    held(tid(2), card("a").uri, day(2));
    const shown = await seen(card("a").uri);
    removeOnly(1);
    expect(await bookmarks.unsave(ME, shown)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(await bookmarks.matching(ME, () => true)).toMatchObject({ ok: true, value: [{ target: card("a") }] });
    removeOnly(9);
    expect((await bookmarks.unsave(ME, shown)).ok).toBe(true);
    expect(keysOf()).toEqual([]);
  });

  test("leaves a record another app pointed elsewhere meanwhile, and says so", async () => {
    const w = world();
    w.held(KEY, card("a").uri, day(1));
    const shown = await w.seen(card("a").uri);
    w.onRemoval(() => w.held(KEY, card("b").uri, day(1)));
    expect(await w.bookmarks.unsave(ME, shown)).toEqual({ ok: false, failure: "changed" });
    const left = await w.bookmarks.list(ME, 30);
    expect(left.ok && left.value.bookmarks.map(({ target: saved }) => saved)).toEqual([card("b")]);
  });
});

describe("list", () => {
  const all = async (bookmarks: ReturnType<typeof world>["bookmarks"], size: number, between = () => {}) => {
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = await bookmarks.list(ME, size, cursor);
      if (!page.ok) throw new Error(page.failure);
      pages.push(page.value.bookmarks.map(({ target }) => target.uri.slice(target.uri.lastIndexOf("/") + 1)));
      ({ cursor } = page.value);
      between();
    } while (cursor !== undefined);
    return pages;
  };

  test("shows each target once, at its first save, newest first", async () => {
    const { bookmarks, held } = world();
    held(tid(1), card("a").uri, day(1));
    held(tid(2), card("b").uri, day(2));
    held(tid(3), card("a").uri, day(3));
    const listed = await bookmarks.list(ME, 30);
    expect(listed).toEqual({
      ok: true,
      value: {
        bookmarks: [
          { key: tid(2), target: card("b"), createdAt: day(2), records: versions(tid(2)) },
          { key: tid(1), target: card("a"), createdAt: day(1), records: versions(tid(1), tid(3)) },
        ],
      },
    });
  });

  test("orders by the moment, however the time is written", async () => {
    const { bookmarks, held } = world();
    held(tid(1), card("later").uri, "2026-01-01T12:00:00+01:00");
    held(tid(2), card("earlier").uri, "2026-01-01T10:59:59Z");
    expect(await all(bookmarks, 30)).toEqual([["later", "earlier"]]);
  });

  test("pages through bookmarks of one moment without losing or repeating one", async () => {
    const { bookmarks, held } = world();
    for (let n = 0; n < 7; n++) held(tid(n), card(`c${n}`).uri, day(1));
    const pages = await all(bookmarks, 3);
    expect(pages.map((page) => page.length)).toEqual([3, 3, 1]);
    expect(new Set(pages.flat()).size).toBe(7);
  });

  test("skips nothing when the bookmark a page ended on is removed before the next", async () => {
    const { bookmarks, held, records } = world();
    for (let n = 1; n <= 4; n++) held(tid(n), card(`c${n}`).uri, day(n));
    const pages = await all(bookmarks, 2, () => records.delete(`${ME} ${COMMUNITY_BOOKMARK} ${tid(3)}`));
    expect(pages).toEqual([
      ["c4", "c3"],
      ["c2", "c1"],
    ]);
  });

  test("refuses a cursor it did not make", async () => {
    const { bookmarks } = world();
    for (const cursor of ["", "30", "%%%", btoa("x y"), btoa("1 ../x")])
      expect(await bookmarks.list(ME, 30, cursor)).toEqual({ ok: false, failure: "invalid" });
  });

  test("shows an address unset cannot open as such, so the member can remove it, and skips what is no bookmark", async () => {
    const { bookmarks, held, records } = world();
    held(tid(1), "mailto:someone@example.com", day(1));
    held(tid(2), card("a").uri, "yesterday");
    records.set(`${ME} ${COMMUNITY_BOOKMARK} ${tid(3)}`, { subject: 7 });
    expect(await bookmarks.list(ME, 30)).toMatchObject({
      ok: true,
      value: { bookmarks: [{ key: tid(1), target: { kind: "other", uri: "mailto:someone@example.com" } }] },
    });
  });
});

describe("a plugin's save", () => {
  const CAUSE = { id: "event/a", at: Date.UTC(2026, 11, 23, 8, 0, 0, 250) };
  const A = card("a").uri;
  /** The key a save has where nothing is saved yet. */
  const keyOf = async (did = ME, plugin = "hello", subject = A, cause = CAUSE) => {
    const { bookmarks, keysOf } = world();
    expect(await bookmarks.addFor(did, plugin, subject, cause, always)).toBe("saved");
    return keysOf(did)[0] ?? "";
  };

  test("has one key for one call, in the second of its cause, and another for any other call", async () => {
    const key = await keyOf();
    expect(await keyOf(ME, "hello", A, { ...CAUSE })).toBe(key);
    const others = [
      await keyOf(YOU),
      await keyOf(ME, "notes"),
      await keyOf(ME, "hello", card("b").uri),
      await keyOf(ME, "hello", A, { ...CAUSE, id: "event/b" }),
    ];
    expect(new Set([key, ...others]).size).toBe(5);
    const second = Math.floor(CAUSE.at / 1000) * 1_000_000;
    for (let n = 0; n < 200; n++) {
      const [at = 0, clockId = 0] = (await keyOf(ME, "hello", card(`k${n}`).uri)).split("-").map(Number);
      expect(at >= second && at < second + 1_000_000).toBe(true);
      expect(clockId >= 0 && clockId < 1024).toBe(true);
    }
  });

  test("made again after its answer was lost is one record, however late the first lands", async () => {
    const { bookmarks, keysOf, loseAnswers, landLate } = world();
    loseAnswers(true);
    expect(await bookmarks.addFor(ME, "hello", A, CAUSE, always)).toBe("unavailable");
    loseAnswers(false);
    expect(await bookmarks.addFor(ME, "hello", A, CAUSE, always)).toBe("saved");
    landLate();
    expect(keysOf()).toEqual([await keyOf()]);
  });

  test("never writes over a bookmark of another target under its key", async () => {
    const { bookmarks, held, keysOf } = world();
    held(await keyOf(), card("mine").uri, day(1));
    expect(await bookmarks.addFor(ME, "hello", A, CAUSE, always)).toBe("saved");
    expect(keysOf()).toHaveLength(2);
    expect((await bookmarks.matching(ME, ({ uri }) => uri === card("mine").uri)).ok).toBe(true);
  });

  test("answers the same whether or not the member had saved the target", async () => {
    const { bookmarks, held, keysOf } = world();
    held(KEY, card("mine").uri, day(1));
    const [again, fresh] = [
      await bookmarks.addFor(ME, "hello", card("mine").uri, CAUSE, always),
      await bookmarks.addFor(ME, "hello", card("new").uri, CAUSE, always),
    ];
    expect(again).toBe("saved");
    expect(fresh).toEqual(again);
    expect(keysOf()).toHaveLength(2);
  });

  test.each(["mine", "new"])("is refused before it says anything about the member's bookmarks: %s", async (rkey) => {
    for (const [limited, answer] of [
      ["over", "rate_limited"],
      ["unavailable", "unavailable"],
    ] as const) {
      const { bookmarks, held, keysOf } = world(limited);
      held(KEY, card("mine").uri, day(1));
      expect(await bookmarks.addFor(ME, "hello", card(rkey).uri, CAUSE, always)).toBe(answer);
      expect(keysOf()).toEqual([KEY]);
    }
    const { bookmarks, held, keysOf } = world();
    held(KEY, card("mine").uri, day(1));
    expect(await bookmarks.addFor(ME, "hello", card(rkey).uri, CAUSE, async () => false)).toBe("denied");
    expect(keysOf()).toEqual([KEY]);
    for (let n = 1; n < RECORD_LIMIT; n++) held(tid(n), card(`c${n}`).uri, day(1));
    expect(await bookmarks.addFor(ME, "hello", card(rkey).uri, CAUSE, always)).toBe("full");
  });

  test("leaves the record a member's own save would, naming no plugin", async () => {
    const { bookmarks, records } = world();
    await bookmarks.addFor(ME, "hello", A, CAUSE, always);
    expect([...records.values()].map((record) => Object.keys(record as object).toSorted())).toEqual([
      ["$type", "createdAt", "subject"],
    ]);
  });
});
