// The bookmark routes over an in-memory private space: saving, the subject filter, listing with owners, removing,
// and the refusals.
import { describe, expect, test } from "bun:test";
import { createBookmarks } from "./service.ts";
import type { Did } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps, WEB_ORIGIN } from "../../app-tests/test-deps/index.ts";

/** A plugin whose permission stands when its write is made. */
const always = async () => true;

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const BEA = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const GROUP = "did:plc:cccccccccccccccccccccccc" as Did;
const GONE = "did:plc:dddddddddddddddddddddddd" as Did;
const signedIn = { current: async () => ({ did: ME, expiresAt: new Date() }) };
const allowed = { may: async () => "allow" as const };
const page = (did: Did) => `at://${did}/sh.unset.actor.page/self`;

function app(overrides: Record<string, unknown> = {}) {
  const records = new Map<string, unknown>();
  const ok = <T>(value: T) => Promise.resolve({ ok: true as const, value });
  const bookmarks = createBookmarks({
    own: {
      get: (did, c, r) => ok(records.has(`${did} ${c} ${r}`) ? { value: records.get(`${did} ${c} ${r}`) } : null),
      list: (did, c) =>
        ok(
          [...records]
            .filter(([k]) => k.startsWith(`${did} ${c} `))
            .map(([k, value]) => ({ rkey: k.split(" ")[2] as string, value })),
        ),
      put: (did, c, r, v) => ok(records.set(`${did} ${c} ${r}`, v)),
      remove: (did, c, r) => ok(records.delete(`${did} ${c} ${r}`)),
    },
    now: (() => {
      let second = 0;
      return () => new Date(Date.UTC(2026, 11, 9, 0, 0, second++)).toISOString();
    })(),
  });
  const api = internalApi(
    testDeps({
      sessions: signedIn,
      authorizer: allowed,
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
  return Object.assign(api, { saveFor: bookmarks.saveFor });
}

const call = (method: string, path: string, body?: unknown) =>
  new Request(`http://backend${path}`, {
    method,
    headers: {
      cookie: "s=1",
      origin: WEB_ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("bookmark routes", () => {
  test("saves pages, a community and a card, and lists them newest first with who holds each", async () => {
    const api = app();
    for (const subject of [page(BEA), page(GROUP), `at://${BEA}/sh.unset.card/3lzy2ji4nxx2k`, page(GONE)]) {
      expect((await api.handle(call("POST", "/me/bookmarks", { subject }))).status).toBe(200);
    }
    const listed = (await (await api.handle(call("GET", "/me/bookmarks"))).json()) as {
      data: { kind: string; did: string; owner?: { handle: string; displayName?: string } }[];
    };
    expect(listed.data.map(({ kind, did, owner }) => [kind, did, owner?.displayName ?? owner?.handle ?? null])).toEqual(
      [
        ["page", GONE, null],
        ["card", BEA, "Bea"],
        ["community", GROUP, "Knitters"],
        ["page", BEA, "Bea"],
      ],
    );
  });

  test("the subject filter answers whether one page is saved, and its key removes it", async () => {
    const api = app();
    const filter = `/me/bookmarks?subject=${encodeURIComponent(page(BEA))}`;
    expect(await (await api.handle(call("GET", filter))).json()).toEqual({ data: [] });
    const saved = (await (await api.handle(call("POST", "/me/bookmarks", { subject: page(BEA) }))).json()) as {
      key: string;
    };
    const found = (await (await api.handle(call("GET", filter))).json()) as { data: { key: string }[] };
    expect(found.data.map((entry) => entry.key)).toEqual([saved.key]);
    expect((await api.handle(call("DELETE", `/me/bookmarks/${saved.key}`))).status).toBe(204);
    expect(await (await api.handle(call("GET", filter))).json()).toEqual({ data: [] });
  });

  test("the owner filter lists only that page and the cards saved from it", async () => {
    const api = app();
    const card = `at://${BEA}/sh.unset.card/3lzy2ji4nxx2k`;
    for (const subject of [page(BEA), card, `at://${GROUP}/sh.unset.card/3lzy2ji4nxx2k`]) {
      await api.handle(call("POST", "/me/bookmarks", { subject }));
    }
    const found = (await (await api.handle(call("GET", `/me/bookmarks?owner=${BEA}`))).json()) as {
      data: { subject: string }[];
      cursor?: string;
    };
    expect(found.data.map((entry) => entry.subject).toSorted()).toEqual([page(BEA), card].toSorted());
    expect(found.cursor).toBeUndefined();
  });

  test("pages through with a cursor", async () => {
    const api = app();
    await api.handle(call("POST", "/me/bookmarks", { subject: page(BEA) }));
    await api.handle(call("POST", "/me/bookmarks", { subject: page(GROUP) }));
    const first = (await (await api.handle(call("GET", "/me/bookmarks?limit=1"))).json()) as { cursor?: string };
    expect(first.cursor).toBe("1");
    const second = (await (await api.handle(call("GET", "/me/bookmarks?limit=1&cursor=1"))).json()) as {
      data: unknown[];
      cursor?: string;
    };
    expect(second.data.length).toBe(1);
    expect(second.cursor).toBeUndefined();
  });

  test("refuses a subject that is not a page or card named with a DID", async () => {
    const api = app();
    for (const subject of ["at://bea.test/sh.unset.actor.page/self", `at://${BEA}/app.bsky.feed.post/x`]) {
      expect((await api.handle(call("POST", "/me/bookmarks", { subject }))).status).toBe(400);
    }
  });

  test("no session is 401, a denial 403, no decision 503", async () => {
    const none = app({ sessions: { current: async () => null } });
    expect((await none.handle(call("GET", "/me/bookmarks"))).status).toBe(401);
    const denied = app({ authorizer: { may: async () => "deny" } });
    expect((await denied.handle(call("POST", "/me/bookmarks", { subject: page(BEA) }))).status).toBe(403);
    const unknown = app({ authorizer: { may: async () => "unavailable" } });
    expect((await unknown.handle(call("DELETE", `/me/bookmarks/${"a".repeat(32)}`))).status).toBe(503);
  });

  test("a PDS that cannot be reached is 503, and an ended grant 401", async () => {
    const failing = (failure: string) =>
      app({
        bookmarks: {
          list: async () => ({ ok: false, failure }),
          find: async () => ({ ok: false, failure }),
          add: async () => ({ ok: false, failure }),
          remove: async () => ({ ok: false, failure }),
        },
      });
    expect((await failing("pds_unreachable").handle(call("GET", "/me/bookmarks"))).status).toBe(503);
    expect((await failing("session_ended").handle(call("POST", "/me/bookmarks", { subject: page(BEA) }))).status).toBe(
      401,
    );
    expect((await failing("bookmarks_full").handle(call("POST", "/me/bookmarks", { subject: page(BEA) }))).status).toBe(
      409,
    );
  });

  test("lists what a plugin saved: a record as a plain record, a place with the plugin's title", async () => {
    const api = app({ plugins: { titles: async () => new Map([["notes", "Notes"]]) } });
    const post = `at://${BEA}/app.bsky.feed.post/3l`;
    await api.saveFor(ME, "notes", { subject: post }, always);
    await api.saveFor(ME, "gone", { href: "list?id=7" }, always);
    const listed = (await (await api.handle(call("GET", "/me/bookmarks"))).json()) as { data: unknown[] };
    expect(listed.data).toEqual([
      {
        key: expect.any(String) as string,
        kind: "place",
        createdAt: expect.any(String) as string,
        place: { plugin: { name: "gone", title: "gone" }, href: "list?id=7" },
        via: { name: "gone", title: "gone" },
      },
      {
        key: expect.any(String) as string,
        kind: "record",
        createdAt: expect.any(String) as string,
        subject: post,
        did: BEA,
        rkey: "3l",
        via: { name: "notes", title: "Notes" },
      },
    ]);
  });
});
