import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { internalApi } from "../../app.ts";
import { testDeps } from "../../app-tests/test-deps/index.ts";
import { problemOf } from "../../app-tests/test-deps/requests.ts";

describe("who sees the caller's profile", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const patch = (app: ReturnType<typeof internalApi>, body: unknown) =>
    app.handle(
      new Request("http://backend/me/page", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test("the level is the session's own, read and set", async () => {
    const asked: [string, Did, string?][] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        // No cards to move to match the new level (card-visibility.ts rehomeCards).
        cards: { loadPage: async () => ({ ok: true, value: null }) },
        pages: {
          get: async (did) => {
            asked.push(["get", did]);
            return { ok: true, visibility: "signed-in" };
          },
          set: async (did, visibility) => {
            asked.push(["set", did, visibility]);
            return { ok: true, visibility };
          },
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page"));
    expect(await read.json()).toEqual({ visibility: "signed-in" });
    const set = await patch(app, { visibility: "owner-only" });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({ visibility: "owner-only" });
    expect(asked).toEqual([
      ["get", ME],
      ["set", ME, "owner-only"],
    ]);
  });

  test("a level that left a card where it was answers how many and queues the page for the page job", async () => {
    const queued: Did[] = [];
    const settled = (unread: boolean) =>
      internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          // An unreadable page moves nothing and counts one card left (card-visibility.ts rehomeCards).
          cards: {
            loadPage: async () => (unread ? { ok: false, failure: "pds_unreachable" } : { ok: true, value: null }),
          },
          pages: { set: async (_did, visibility) => ({ ok: true, visibility }) },
          pageChanges: { enqueue: async (did) => void queued.push(did) },
        }),
      );
    const left = await patch(settled(true), { visibility: "owner-only" });
    expect(await left.json()).toEqual({ visibility: "owner-only", unmoved: 1 });
    expect(queued).toEqual([ME]);
    const moved = await patch(settled(false), { visibility: "owner-only" });
    expect(await moved.json()).toEqual({ visibility: "owner-only" });
    expect(queued).toEqual([ME]);
  });

  test("a level the lexicon does not know, or none, never reaches the operation", async () => {
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const body of [{}, { visibility: "acquaintances" }, { visibility: null }]) {
      const response = await patch(app, body);
      expect(response.status).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("both ask the authorizer about the caller's own profile, and a denial reaches nothing", async () => {
    const asked: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: {
          may: async (_principal, action, resource) => {
            asked.push({ action, resource });
            return "deny";
          },
        },
      }),
    );
    expect((await app.handle(new Request("http://backend/me/page"))).status).toBe(403);
    expect((await patch(app, { visibility: "public" })).status).toBe(403);
    const own = { kind: "profile", id: ME };
    expect(asked).toEqual([
      { action: "read", resource: own },
      { action: "update", resource: own },
    ]);
  });

  test("no decision from the authorizer is a 503, and neither read nor write runs", async () => {
    // The `authorization_unavailable` case below is pages.set failing. This one is the check itself.
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: { may: async () => "unavailable" },
      }),
    );
    for (const response of [
      await app.handle(new Request("http://backend/me/page")),
      await patch(app, { visibility: "public" }),
    ]) {
      expect(response.status).toBe(503);
      expect(((await problemOf(response)) as { code: string }).code).toBe("authorization_unavailable");
    }
  });

  test("each write failure has its status", async () => {
    const cases = [
      ["session_ended", 401],
      ["scope_missing", 403],
      ["conflict", 409],
      ["failed", 502],
      ["pds_unreachable", 503],
      ["authorization_unavailable", 503],
    ] as const;
    for (const [reason, status] of cases) {
      const app = internalApi(
        testDeps({
          sessions: signedIn,
          authorizer: allowed,
          pages: { set: async () => ({ ok: false, reason }) },
        }),
      );
      const response = await patch(app, { visibility: "public" });
      expect(response.status).toBe(status);
      expect(((await problemOf(response)) as { code: string }).code).toBe(reason);
    }
  });
});

describe("saving the caller's cards", () => {
  const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
  const signedIn = {
    current: async () => ({ did: ME, expiresAt: new Date() }),
  };
  const allowed = { may: async () => "allow" as const };
  const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
  const save = (app: ReturnType<typeof internalApi>, documents: unknown) =>
    app.handle(
      new Request("http://backend/me/page/documents", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documents }),
      }),
    );

  test("a known card without its CID, a new card with one, or one card twice never reaches the PDS", async () => {
    // testDeps' cards fail the test if called, so reaching one fails here.
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const documents of [
      [{ rkey: "3jzfcijpj2z2a", cid: "", text: "Later" }],
      [{ rkey: "", cid: CID, text: "A new shore" }],
      // A new card without the key it is to have.
      [{ rkey: "", cid: "", text: "A new shore" }],
      [{ rkey: "", cid: "", content: { kind: "skills", items: ["Clay"] } }],
      // The key of a card to make, on one that is there.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, key: "3jzfcijpj2z2k", text: "Later" }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, key: "3jzfcijpj2z2a", content: { kind: "skills", items: ["Clay"] } }],
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Again" },
      ],
      // A card both edited and deleted, or deleted twice.
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      ],
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
        { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      ],
      // A card both edited and placed.
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Later" },
        { rkey: "3jzfcijpj2z2a", cid: CID, place: true },
      ],
    ]) {
      const response = await save(app, documents);
      expect(response.status).toBe(400);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("a delete without its card or CID, a layout below the lexicon's minimums or an unknown surface is 422", async () => {
    // testDeps' cards fail the test if called, so reaching one fails here.
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    for (const documents of [
      // A delete names a card and its CID.
      [{ rkey: "", cid: "", delete: true }],
      [{ rkey: "3jzfcijpj2z2a", cid: "", delete: true }],
      // Layouts below the lexicon's minimums, or not whole numbers.
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: -1, y: 0, w: 1, h: 1 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0, y: 0, w: 0, h: 1 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0, y: 0, w: 1, h: 0 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0.5, y: 0, w: 1, h: 1 },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          text: "Later",
          layout: { x: 0, y: 0, w: 1 },
        },
      ],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "Later", surface: "glass" }],
      // An edit the edit shape refuses is never taken as a place-only entry with its text dropped.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "" }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, text: "x".repeat(80_001) }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, surface: "plain" }],
      // A place-only entry names a stored card and its CID, and a layout at the lexicon's minimums.
      [{ rkey: "", cid: "", place: true }],
      [{ rkey: "3jzfcijpj2z2a", cid: "", place: true }],
      [
        {
          rkey: "3jzfcijpj2z2a",
          cid: CID,
          place: true,
          layout: { x: 0, y: 0, w: 0, h: 1 },
        },
      ],
      // Without its marker an entry with no text is neither an edit nor a place.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, layout: { x: 0, y: 0, w: 1, h: 1 } }],
      // A restyle names a stored card, its CID and a surface this version knows.
      [{ rkey: "3jzfcijpj2z2a", cid: CID, restyle: true }],
      [{ rkey: "3jzfcijpj2z2a", cid: CID, restyle: true, surface: "glass" }],
      [{ rkey: "3jzfcijpj2z2a", cid: "", restyle: true, surface: "plain" }],
      // A new card's key is a TID: 13 characters of its alphabet, the first of them no later than j.
      ...["", "self", "3jzfcijpj2z2", "3jzfcijpj2z2aa", "zjzfcijpj2z2a", "3jzfcijpj2z21", "3JZFCIJPJ2Z2A"].map(
        (key) => [{ rkey: "", cid: "", key, text: "New" }],
      ),
    ]) {
      const response = await save(app, documents);
      expect(response.status, JSON.stringify(documents).slice(0, 120)).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("an edit that also says delete is an edit: Elysia drops the field the edit schema does not name", async () => {
    // Pins the actual behaviour (unknown fields are removed, not refused), so a card is never deleted by accident.
    const NOTE = `at://${ME}/sh.unset.card/3jzfcijpj2z2a`;
    const ops: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [{ uri: NOTE }] },
          }),
          loadCard: async () => ({
            ok: true,
            cid: CID,
            value: {
              $type: "sh.unset.card",
              content: { $type: "sh.unset.md.defs#document", text: "Shore" },
            },
          }),
          applyWrites: async (_did, writes) => {
            ops.push(...writes.map((write) => `${write.op} ${write.rkey}`));
            return { ok: true, records: [{ rkey: "3jzfcijpj2z2a", cid: CID }] };
          },
        },
      }),
    );
    const response = await save(app, [
      { rkey: "3jzfcijpj2z2a", cid: CID, audience: "public", text: "Later", delete: true },
    ]);
    expect(response.status).toBe(200);
    expect(ops).toEqual(["update 3jzfcijpj2z2a"]);
    expect(((await response.json()) as { deleted: unknown }).deleted).toEqual([]);
  });

  test("a delete, a layout, a removed layout and a surface are accepted", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        narrowings: {
          ...testDeps().narrowings,
          begin: async (_did, ask) => ({ ...ask, version: "1", state: "moving", rev: null }),
        },
        cards: {
          loadPage: async () => ({ ok: true, value: null }),
          latestCommit: async () => ({ ok: false, failure: "pds_unreachable" }),
        },
      }),
    );
    const response = await save(app, [
      { rkey: "3jzfcijpj2z2a", cid: CID, delete: true },
      {
        rkey: "3jzfcijpj2z2b",
        cid: CID,
        text: "Later",
        layout: { x: 0, y: 0, w: 5, h: 1 },
        surface: "plain",
      },
      { rkey: "3jzfcijpj2z2d", cid: CID, text: "After", layout: null },
      {
        rkey: "3jzfcijpj2z2e",
        cid: CID,
        place: true,
        layout: { x: 1, y: 2, w: 3, h: 1 },
      },
      { rkey: "3jzfcijpj2z2f", cid: CID, place: true },
      {
        rkey: "3jzfcijpj2z2g",
        cid: CID,
        restyle: true,
        surface: "outlined",
        layout: null,
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { unsaved: unknown }).unsaved).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0 },
      { rkey: "3jzfcijpj2z2b", index: 1 },
      { rkey: "3jzfcijpj2z2d", index: 2 },
      { rkey: "3jzfcijpj2z2e", index: 3 },
      { rkey: "3jzfcijpj2z2f", index: 4 },
      { rkey: "3jzfcijpj2z2g", index: 5 },
    ]);
  });

  test("the owner reads an empty card with its empty body and an unknown kind without one", async () => {
    const EMPTY = `at://${ME}/sh.unset.card/3jzfcijpj2z2e`;
    const UNKNOWN = `at://${ME}/sh.unset.card/3jzfcijpj2z2u`;
    const values: Record<string, unknown> = {
      "3jzfcijpj2z2e": {
        $type: "sh.unset.card",
        content: { $type: "sh.unset.card.skills", items: [] },
      },
      "3jzfcijpj2z2u": {
        $type: "sh.unset.card",
        surface: "plain",
        content: { $type: "com.example.card" },
      },
    };
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          loadPage: async () => ({
            ok: true,
            value: {
              $type: "sh.unset.actor.page",
              cards: [{ uri: EMPTY }, { uri: UNKNOWN, layout: { x: 0, y: 0, w: 1, h: 1 } }],
            },
          }),
          loadCard: async (_did, rkey) => ({
            ok: true,
            cid: CID,
            value: values[rkey],
          }),
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page/documents"));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      cards: [
        { kind: "skills", rkey: "3jzfcijpj2z2e", cid: CID, items: [] },
        {
          kind: "unknown",
          rkey: "3jzfcijpj2z2u",
          cid: CID,
          surface: "plain",
          layout: { x: 0, y: 0, w: 1, h: 1 },
        },
      ],
    });
  });

  test("the owner reads their private cards after the public ones, each with its level", async () => {
    const PUBLIC = `at://${ME}/sh.unset.card/3jzfcijpj2z2p`;
    const MINE = `at://${ME}/sh.unset.card/3jzfcijpj2z2m`;
    const card = (text: string) => ({
      $type: "sh.unset.card",
      content: { $type: "sh.unset.md.defs#document", text },
    });
    const page = (uri: string, visibility?: string) => ({
      ok: true as const,
      value: {
        $type: "sh.unset.actor.page",
        cards: [{ uri, ...(visibility === undefined ? {} : { visibility }) }],
      },
    });
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          loadPage: async () => page(PUBLIC),
          loadCard: async () => ({ ok: true, cid: CID, value: card("Hi") }),
        },
        privateCards: {
          loadPage: async () => page(MINE, "owner-only"),
          loadCard: async () => ({
            ok: true,
            cid: CID,
            value: card("Only me"),
          }),
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page/documents"));
    expect(((await read.json()) as { cards: unknown[] }).cards).toEqual([
      { kind: "text", rkey: "3jzfcijpj2z2p", cid: CID, text: "Hi" },
      {
        kind: "text",
        rkey: "3jzfcijpj2z2m",
        cid: CID,
        text: "Only me",
        visibility: "owner-only",
      },
    ]);
  });

  test("marking a card for signed-in members records the page's level with the authorizer", async () => {
    const RKEY = "3jzfcijpj2z2m";
    const synced: string[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        pages: { sync: async (did) => (synced.push(did), true) },
        cards: {
          latestCommit: async () => ({ ok: true, cid: "rev1" }),
          loadPage: async () => ({ ok: true, value: { $type: "sh.unset.actor.page", visibility: "public" } }),
          loadCard: async () => ({ ok: false, failure: "not_found" }),
        },
        privateCards: {
          loadPage: async () => ({
            ok: true,
            value: {
              $type: "sh.unset.actor.page",
              cards: [
                {
                  uri: `at://${ME}/sh.unset.card/${RKEY}`,
                  visibility: "owner-only",
                },
              ],
              createdAt: "2026-12-02T00:00:00.000Z",
            },
          }),
          latestCommit: async () => ({ ok: true, cid: "rev1" }),
          loadCard: async () => ({ ok: true, cid: CID, value: {} }),
          applyWrites: async () => ({
            ok: true,
            records: [{ rkey: "self", cid: CID }],
          }),
        },
      }),
    );
    const response = await app.handle(
      new Request(`http://backend/me/page/cards/${RKEY}/visibility`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cid: CID, visibility: "signed-in" }),
      }),
    );
    expect(await response.json()).toEqual({
      cid: CID,
      visibility: "signed-in",
    });
    expect(synced).toEqual([ME]);
  });

  test("the owner reads a links card with its rkey and CID, and a restyle writes only its surface", async () => {
    const LINKS = `at://${ME}/sh.unset.card/3jzfcijpj2z2l`;
    const links = {
      $type: "sh.unset.card",
      content: {
        $type: "sh.unset.card.links",
        items: [{ uri: "https://example.com" }],
      },
      createdAt: "2026-11-25T15:00:00.000Z",
    };
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: {
              $type: "sh.unset.actor.page",
              cards: [{ uri: LINKS, layout: { x: 0, y: 0, w: 1, h: 2 } }],
            },
          }),
          loadCard: async () => ({ ok: true, cid: CID, value: links }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2l", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const read = await app.handle(new Request("http://backend/me/page/documents"));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({
      cards: [
        {
          kind: "links",
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          layout: { x: 0, y: 0, w: 1, h: 2 },
          items: [{ uri: "https://example.com" }],
        },
      ],
    });
    // An entry that names both markers is a restyle, so its surface is never dropped.
    const response = await save(app, [
      {
        rkey: "3jzfcijpj2z2l",
        cid: CID,
        restyle: true,
        place: true,
        surface: "plain",
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { saved: unknown }).saved).toEqual([
      { rkey: "3jzfcijpj2z2l", cid: "bafyrei-next", index: 0 },
    ]);
    expect(written).toEqual([{ ...links, surface: "plain" }]);
  });

  test("a content write names a kind this version writes, with known values only", async () => {
    // testDeps' cards fail the test if called, so reaching one fails here.
    const app = internalApi(testDeps({ sessions: signedIn, authorizer: allowed }));
    const site = { uri: "https://example.com" };
    for (const documents of [
      // A markdown card keeps its text edit, and a kind this version does not know is not written.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "text", text: "Shore" },
        },
      ],
      [{ rkey: "3jzfcijpj2z2l", cid: CID, content: { kind: "unknown" } }],
      // Values the lexicon leaves open, which the editor only offers known ones of.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", show: "grid", items: [site] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", items: [{ ...site, icon: "myspace" }] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "contact",
            buttons: [{ type: "link", uri: site.uri, preset: "donate" }],
          },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "contact",
            buttons: [{ type: "phone", number: "1" }],
          },
        },
      ],
      // The lexicon's list lengths and code-unit bounds, and a link with no address.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "links",
            items: Array.from({ length: 21 }, () => site),
          },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", title: "x".repeat(1001), items: [] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "links", items: [{ uri: "" }] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "contact",
            buttons: Array.from({ length: 6 }, () => ({
              type: "email",
              address: "a@b.c",
            })),
          },
        },
      ],
      // The other kinds' shapes: a skill too long, a project without a title, an article without its address, an
      // unknown pictures show, a crop outside the lexicon's ranges, and code text over its bound.
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "skills", items: ["x".repeat(401)] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "projects", items: [{ tag: "New" }] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "article", title: "Shore" },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "pictures", show: "grid", images: [] },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: {
            kind: "pictures",
            images: [
              {
                image: {
                  uri: "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.embed.image/3jzfcijpj2z2i",
                  cid: CID,
                },
                alt: "",
                crop: { aspect: "1:1", x: 10_000, y: 0, width: 1, height: 1 },
              },
            ],
          },
        },
      ],
      [
        {
          rkey: "3jzfcijpj2z2l",
          cid: CID,
          content: { kind: "code", text: "x".repeat(40_001) },
        },
      ],
    ]) {
      const response = await save(app, documents);
      expect(response.status, JSON.stringify(documents).slice(0, 120)).toBe(422);
      expect(((await problemOf(response)) as { code: string }).code).toBe("invalid_request");
    }
  });

  test("a content write that also says place or restyle is a content write with its surface, and a refusal names its field", async () => {
    const LINKS = `at://${ME}/sh.unset.card/3jzfcijpj2z2l`;
    const links = {
      $type: "sh.unset.card",
      surface: "plain",
      content: {
        $type: "sh.unset.card.links",
        items: [{ uri: "https://example.com" }],
      },
      createdAt: "2026-11-25T15:00:00.000Z",
    };
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [{ uri: LINKS }] },
          }),
          loadCard: async () => ({ ok: true, cid: CID, value: links }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2l", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const content = {
      kind: "links",
      title: "Elsewhere",
      items: [{ uri: "https://example.org", icon: "github" }],
    };
    const response = await save(app, [
      {
        rkey: "3jzfcijpj2z2l",
        cid: CID,
        audience: "public",
        content,
        place: true,
        restyle: true,
        surface: "outlined",
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { saved: unknown }).saved).toEqual([
      { rkey: "3jzfcijpj2z2l", cid: "bafyrei-next", index: 0 },
    ]);
    expect(written).toEqual([
      {
        ...links,
        surface: "outlined",
        content: {
          $type: "sh.unset.card.links",
          title: "Elsewhere",
          items: [{ uri: "https://example.org", icon: "github" }],
        },
      },
    ]);
    const refused = await save(app, [
      {
        rkey: "3jzfcijpj2z2l",
        cid: CID,
        audience: "public",
        content: { kind: "links", items: [{ uri: "ftp://example.org" }] },
      },
    ]);
    expect(refused.status).toBe(200);
    expect(((await refused.json()) as { refused: unknown }).refused).toEqual([
      {
        rkey: "3jzfcijpj2z2l",
        code: "uri_scheme",
        index: 0,
        field: "items/0/uri",
      },
    ]);
  });

  test("content with an empty rkey and CID creates a card, and an rkey without a CID or the reverse is a malformed save", async () => {
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        privateCards: { loadCard: async () => ({ ok: false, failure: "not_found" }) },
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [] },
          }),
          loadCard: async () => ({ ok: false, failure: "not_found" }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2n", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const response = await save(app, [
      {
        rkey: "",
        cid: "",
        key: "3jzfcijpj2z2n",
        audience: "public",
        content: { kind: "skills", items: ["Svelte"] },
        surface: "outlined",
      },
    ]);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { saved: unknown }).saved).toEqual([
      { rkey: "3jzfcijpj2z2n", cid: "bafyrei-next", index: 0 },
    ]);
    expect(written[0]).toMatchObject({
      $type: "sh.unset.card",
      surface: "outlined",
      content: { $type: "sh.unset.card.skills", items: ["Svelte"] },
    });
    for (const [rkey, cid] of [
      ["", CID],
      ["3jzfcijpj2z2l", ""],
    ]) {
      const malformed = await save(app, [{ rkey, cid, content: { kind: "skills", items: [] } }]);
      expect(malformed.status).toBe(400);
    }
  });

  test("a pictures content write reorders the card's images, and a new image is refused by its place", async () => {
    const PICTURES = `at://${ME}/sh.unset.card/3jzfcijpj2z2p`;
    const use = (rkey: string) => ({
      image: { uri: `at://${ME}/sh.unset.embed.image/${rkey}`, cid: CID },
      alt: `Picture ${rkey}`,
    });
    const pictures = {
      $type: "sh.unset.card",
      content: {
        $type: "sh.unset.card.pictures",
        images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2j")],
      },
      createdAt: "2026-11-25T15:00:00.000Z",
    };
    const written: unknown[] = [];
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          latestCommit: async () => ({ ok: true, cid: CID }),
          loadPage: async () => ({
            ok: true,
            value: { $type: "sh.unset.actor.page", cards: [{ uri: PICTURES }] },
          }),
          loadCard: async () => ({ ok: true, cid: CID, value: pictures }),
          applyWrites: async (_did, writes) => {
            written.push(...writes.map((write) => write.record));
            return {
              ok: true,
              records: [{ rkey: "3jzfcijpj2z2p", cid: "bafyrei-next" }],
            };
          },
        },
      }),
    );
    const reordered = [use("3jzfcijpj2z2j"), { ...use("3jzfcijpj2z2i"), alt: "A shoreline" }];
    const response = await save(app, [
      {
        rkey: "3jzfcijpj2z2p",
        cid: CID,
        audience: "public",
        content: { kind: "pictures", show: "mosaic", images: reordered },
      },
    ]);
    expect(response.status).toBe(200);
    expect(written).toEqual([
      {
        ...pictures,
        content: {
          $type: "sh.unset.card.pictures",
          show: "mosaic",
          images: reordered,
        },
      },
    ]);
    const refused = await save(app, [
      {
        rkey: "3jzfcijpj2z2p",
        cid: CID,
        audience: "public",
        content: {
          kind: "pictures",
          images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2z")],
        },
      },
    ]);
    expect(((await refused.json()) as { refused: unknown }).refused).toEqual([
      { rkey: "3jzfcijpj2z2p", code: "image_new", index: 0, field: "images/1" },
    ]);
  });

  test("several new cards, each with an empty rkey and CID, are accepted", async () => {
    const app = internalApi(
      testDeps({
        sessions: signedIn,
        authorizer: allowed,
        cards: {
          // A new card's store is read from the page's level first (own-documents.ts saveOwnedPages).
          loadPage: async () => ({ ok: false, failure: "pds_unreachable" }),
          latestCommit: async () => ({ ok: false, failure: "pds_unreachable" }),
        },
      }),
    );
    const response = await save(app, [
      { rkey: "", cid: "", key: "3jzfcijpj2z2k", text: "One" },
      { rkey: "", cid: "", key: "3jzfcijpj2z2m", text: "Two" },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      saved: [],
      deleted: [],
      conflicts: [],
      refused: [],
      unsaved: [
        { rkey: "", index: 0 },
        { rkey: "", index: 1 },
      ],
      stopped: "pds_unreachable",
    });
  });
});

describe("deleting a picture", () => {
  const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
  const remove = (app: ReturnType<typeof internalApi>) =>
    app.handle(new Request(`http://backend/me/pictures/${FILE}?records=3jzfcijpj2z2i`, { method: "DELETE" }));

  test("the avatar's picture takes the avatar back to the generated one first, and a failed reset deletes nothing", async () => {
    const steps: string[] = [];
    const app = (avatar: string | undefined, reset: "ok" | "pds_unreachable") =>
      internalApi(
        testDeps({
          sessions: {
            current: async () => ({ did: ME, expiresAt: new Date() }) as never,
          },
          authorizer: { may: async () => "allow" },
          dropAvatar: async (_did, file) => {
            if (file !== avatar) return { ok: true, dropped: false };
            steps.push("avatar");
            return reset === "ok" ? { ok: true, dropped: true } : { ok: false, reason: reset };
          },
          cards: {
            latestCommit: async () => ({ ok: true, cid: "head", rev: "rev" }),
            listRecords: async (_did, collection) => {
              if (collection === "sh.unset.embed.image") steps.push("delete");
              return { ok: true, records: [] };
            },
          },
          privateCards: {
            listRecords: async () => ({ ok: true, records: [] }),
          },
          narrowings: {
            ...testDeps().narrowings,
            of: async () => [],
            clear: async () => null,
            sending: () => Promise.resolve(),
            sentOn: () => Promise.resolve(undefined),
            begin: async (_did, ask) => ({ ...ask, version: "v", state: "moving", rev: null }),
            update: async (_did, held, to) => ({ ...held, ...to }) as typeof held,
          },
        }),
      );
    expect((await remove(app(FILE, "ok"))).status).toBe(404);
    expect(steps).toEqual(["avatar", "delete"]);
    steps.length = 0;
    expect((await remove(app("bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku", "ok"))).status).toBe(404);
    expect(steps).toEqual(["delete"]);
    steps.length = 0;
    expect((await remove(app(FILE, "pds_unreachable"))).status).toBe(202);
    expect(steps).toEqual(["avatar"]);
  });
});
