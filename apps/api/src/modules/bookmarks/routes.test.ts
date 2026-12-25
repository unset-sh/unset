// The bookmark routes over members' private spaces held in memory: saving and its retry, the filters, listing with who
// holds what was saved, removing, and the refusals. wiring/bookmarks.check.ts asks a real PDS.
import { describe, expect, test } from "bun:test";
import { isTidString } from "@unset-sh/lexicons";
import { createBookmarks } from "./service.ts";
import { memoryRecords } from "./test-records.ts";
import type { Did } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../app-tests/test-deps/index.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const BEA = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const GROUP = "did:plc:cccccccccccccccccccccccc" as Did;
const GONE = "did:plc:dddddddddddddddddddddddd" as Did;
const COLLECTION = "community.lexicon.bookmarks.bookmark";
const page = (did: Did) => `at://${did}/sh.unset.actor.page/self`;
const CARD = `at://${BEA}/sh.unset.card/3lzy2ji4nxx2k`;
const FRIENDS_CARD = `at:space/${BEA}/sh.unset.space.friends/self/${BEA}/sh.unset.card/3lzy2ji4nxx2k`;
const LINK = "https://example.com/a?b=c#d";
const KEYS = ["3lzy2ji4nxx2k", "3lzy2ji4nxx2l", "3lzy2ji4nxx2m", "3lzy2ji4nxx2n", "3lzy2ji4nxx2o", "3lzy2ji4nxx2p"];

const SEEN = { records: [{ key: KEYS[0], version: "v1" }] };

type Entry = {
  key: string;
  kind: string;
  records: { key: string; version: string }[];
  protected?: true;
  subject: string;
  owner?: { handle: string; displayName?: string };
};

/** The API with `who` signed in; `answersLost` has the next save written and its answer lost. */
function app(overrides: Record<string, unknown> = {}) {
  const { own, records } = memoryRecords();
  const state = { who: ME, answersLost: 0, newKeys: 0 };
  let second = 0;
  const bookmarks = createBookmarks({
    own: {
      ...own,
      put: async (...write) => {
        const put = await own.put(...write);
        if (state.answersLost === 0) return put;
        state.answersLost -= 1;
        return { ok: false, failure: "pds_unreachable" };
      },
    },
    now: () => new Date(Date.UTC(2026, 11, 9, 0, 0, second++)).toISOString(),
    newKey: () => `3mzz${String(state.newKeys++).padStart(9, "2")}`,
    recordKeyAt: (at, clockId) => `${at}-${clockId}`,
    pluginLimit: async () => "within",
    serialize: (_did, work) => work(),
  });
  const api = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: state.who, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" as const },
      bookmarks,
      publicProfiles: {
        read: async (actor: string) =>
          actor === BEA
            ? {
                ok: true,
                profile: { did: BEA, handle: "bea.test", displayName: "Bea" },
                cards: [],
                visibility: "public",
              }
            : { ok: false, reason: "not_found" },
      },
      communities: async (actor: string) =>
        actor === GROUP
          ? { ok: true, community: { did: GROUP, handle: "knit.c.test", about: { displayName: "Knitters" } } }
          : { ok: false, reason: "not_found" },
      ...overrides,
    } as never),
  );
  const call = (method: string, path: string, body?: unknown) =>
    api.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: {
          cookie: "s=1",
          origin: WEB_ORIGIN,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const save = (subject: string, key = KEYS[0]) => call("POST", "/me/bookmarks", { subject, key });
  const list = async (query = "") =>
    (await (await call("GET", `/me/bookmarks${query}`)).json()) as { data: Entry[]; cursor?: string };
  /** Removes the records of `subject` as the list shows them now. */
  const unsave = async (subject: string) => {
    const [found] = (await list(`?subject=${encodeURIComponent(subject)}`)).data;
    return call("POST", "/me/bookmarks/removals", { records: found?.records });
  };
  return { call, save, list, unsave, own, records, state };
}

describe("bookmark routes", () => {
  test("save each kind of address, and list them newest first with who holds each", async () => {
    const api = app();
    const saved = [page(BEA), page(GROUP), CARD, FRIENDS_CARD, page(GONE), LINK];
    for (const [n, subject] of saved.entries()) expect((await api.save(subject, KEYS[n])).status).toBe(200);
    const { data } = await api.list();
    expect(data.map((e) => [e.kind, e.protected ?? false, e.owner?.displayName ?? null, e.subject])).toEqual([
      ["link", false, null, LINK],
      ["page", false, null, page(GONE)],
      ["card", true, "Bea", FRIENDS_CARD],
      ["card", false, "Bea", CARD],
      ["community", false, "Knitters", page(GROUP)],
      ["page", false, "Bea", page(BEA)],
    ]);
    expect([...api.records.values()].map(({ collection, value }) => [collection, value])).toEqual(
      saved.map((subject, n) => [
        COLLECTION,
        { $type: COLLECTION, subject, createdAt: new Date(Date.UTC(2026, 11, 9, 0, 0, n)).toISOString() },
      ]),
    );
  });

  test("what an account without a profile holds stays saved, with no owner to name", async () => {
    const without = { ok: false, reason: "no_profile", did: GONE, handle: "gone.test" };
    const api = app({ publicProfiles: { read: async () => without }, communities: async () => ({ ok: false }) });
    expect((await api.save(page(GONE))).status).toBe(200);
    const [saved] = (await api.list()).data;
    expect(saved).toMatchObject({ subject: page(GONE) });
    expect(saved).not.toHaveProperty("owner");
  });

  test("a save sent again after its answer was lost is the same bookmark, under the key it was sent with", async () => {
    const api = app();
    api.state.answersLost = 1;
    expect((await api.save(CARD, KEYS[1])).status).toBe(503);
    const again = await api.save(CARD, KEYS[1]);
    expect([again.status, ((await again.json()) as Entry).key]).toEqual([200, KEYS[1] as string]);
    expect([...api.records.values()].map(({ rkey }) => rkey)).toEqual([KEYS[1] as string]);
  });

  test("an address has one bookmark, however often it is saved", async () => {
    const api = app();
    const first = (await (await api.save(CARD, KEYS[0])).json()) as Entry;
    expect((await (await api.save(CARD, KEYS[1])).json()) as Entry).toEqual(first);
    expect((await api.list()).data.map(({ key }) => key)).toEqual([first.key]);
    expect(api.records.size).toBe(1);
  });

  test("removing an address removes every record of it, other apps' too, and no other bookmark", async () => {
    const api = app();
    await api.save(LINK, KEYS[0]);
    for (const [n, rkey] of [KEYS[1], KEYS[2]].entries())
      await api.own.put(ME, COLLECTION, rkey as string, {
        $type: COLLECTION,
        subject: CARD,
        createdAt: `2026-01-0${n + 1}T00:00:00Z`,
      });
    expect((await api.list()).data.map(({ subject }) => subject)).toEqual([LINK, CARD]);
    expect((await api.unsave(CARD)).status).toBe(204);
    expect([...api.records.values()].map(({ rkey }) => rkey)).toEqual([KEYS[0] as string]);
  });

  test("a member sees and removes only their own", async () => {
    const api = app();
    await api.save(CARD);
    api.state.who = BEA;
    expect(await api.list()).toEqual({ data: [] });
    expect(await api.list(`?subject=${encodeURIComponent(CARD)}`)).toEqual({ data: [] });
    api.state.who = ME;
    const [mine] = (await api.list()).data;
    api.state.who = BEA;
    expect((await api.call("POST", "/me/bookmarks/removals", { records: mine?.records })).status).toBe(204);
    api.state.who = ME;
    expect((await api.list()).data).toHaveLength(1);
  });

  test("a removal sent again after the address was saved again leaves the new bookmark", async () => {
    const api = app();
    const { records } = (await (await api.save(CARD, KEYS[0])).json()) as Entry;
    const remove = () => api.call("POST", "/me/bookmarks/removals", { records });
    expect((await remove()).status).toBe(204);
    await api.save(CARD, KEYS[1]);
    expect((await remove()).status).toBe(204);
    expect((await api.list()).data.map(({ key }) => key)).toEqual([KEYS[1] as string]);
  });

  test("a removal names the records it takes", async () => {
    const api = app();
    await api.save(CARD);
    for (const body of [{ subject: CARD }, { records: [] }, { records: [{ key: KEYS[0] }] }])
      expect((await api.call("POST", "/me/bookmarks/removals", body)).status).toBe(422);
    expect(api.records.size).toBe(1);
  });

  test("the subject filter answers whether that address is saved, letter for letter", async () => {
    const api = app();
    await api.save(FRIENDS_CARD);
    expect((await api.list(`?subject=${encodeURIComponent(FRIENDS_CARD)}`)).data).toHaveLength(1);
    expect((await api.list(`?subject=${encodeURIComponent(CARD)}`)).data).toEqual([]);
  });

  test("the owner filter lists that page and every card saved from it, protected ones too, and nothing else", async () => {
    const api = app();
    for (const [n, subject] of [
      page(BEA),
      CARD,
      FRIENDS_CARD,
      `at://${BEA}/app.bsky.feed.post/3l`,
      `at://${GROUP}/sh.unset.card/3lzy2ji4nxx2k`,
    ].entries())
      await api.save(subject, KEYS[n]);
    const found = await api.list(`?owner=${BEA}`);
    expect(found.data.map(({ subject }) => subject)).toEqual([FRIENDS_CARD, CARD, page(BEA)]);
    expect(found.cursor).toBeUndefined();
  });

  test("pages through with the cursor it gave, and refuses another", async () => {
    const api = app();
    await api.save(page(BEA), KEYS[0]);
    await api.save(page(GROUP), KEYS[1]);
    const first = await api.list("?limit=1");
    const second = await api.list(`?limit=1&cursor=${first.cursor}`);
    expect([...first.data, ...second.data].map(({ subject }) => subject)).toEqual([page(GROUP), page(BEA)]);
    expect(second.cursor).toBeUndefined();
    expect((await api.call("GET", "/me/bookmarks?cursor=1")).status).toBe(400);
  });

  test("refuses an address that is not one unset can open, and a key that is not a TID", async () => {
    const api = app();
    for (const subject of [
      "at://bea.test/sh.unset.actor.page/self",
      "javascript:alert(1)",
      "https://me:secret@example.com/",
      `at:space/${BEA}/sh.unset.space.private/self/${BEA}/sh.unset.card/3lzy2ji4nxx2k`,
    ])
      expect((await api.save(subject)).status, subject).toBe(400);
    expect((await api.save(CARD, "self")).status).toBe(422);
    expect((await api.call("POST", "/me/bookmarks", { subject: CARD })).status).toBe(422);
    expect(api.records.size).toBe(0);
  });

  test("takes the same keys as the protocol's own check", async () => {
    const near = ["jzzzzzzzzzzzz", "kzzzzzzzzzzzz", "3lzy2ji4nxx2", "3lzy2ji4nxx2kk", "3lzy2ji4nxx21", "3LZY2JI4NXX2K"];
    for (const key of ["3lzy2ji4nxx2k", "2222222222222", "3lzy-2ji-4nxx-2k", "3lzy2ji4nxx2k\n", ...near])
      expect((await app().save(CARD, key)).status !== 422, key).toBe(isTidString(key));
  });

  test("no session is 401, a denial 403, no decision 503", async () => {
    expect((await app({ sessions: { current: async () => null } }).call("GET", "/me/bookmarks")).status).toBe(401);
    expect((await app({ authorizer: { may: async () => "deny" } }).save(CARD)).status).toBe(403);
    expect(
      (await app({ authorizer: { may: async () => "unavailable" } }).call("POST", "/me/bookmarks/removals", SEEN))
        .status,
    ).toBe(503);
  });

  test("says what stopped it: the PDS, an ended grant, too many, or a change made meanwhile", async () => {
    const failing = (failure: string) => {
      const fail = async () => ({ ok: false, failure });
      return app({ bookmarks: { list: fail, matching: fail, save: fail, unsave: fail } });
    };
    expect((await failing("pds_unreachable").call("GET", "/me/bookmarks")).status).toBe(503);
    expect((await failing("session_ended").save(CARD)).status).toBe(401);
    expect(await (await failing("bookmarks_full").save(CARD)).json()).toMatchObject({
      status: 409,
      code: "bookmarks_full",
    });
    expect(await (await failing("changed").call("POST", "/me/bookmarks/removals", SEEN)).json()).toMatchObject({
      status: 409,
      code: "bookmark_changed",
    });
  });
});
