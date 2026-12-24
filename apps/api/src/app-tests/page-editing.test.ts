// The two pages unset edits, a member's own and a community's tab, through their routes. Both use the same document
// code, and each asks its own permission: the authorizer about the member's profile, the group host about the tab.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import type { Did } from "../shared/identity/index.ts";
import { testDeps } from "./test-deps/index.ts";
import { pageStore } from "./test-page-store.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const GROUP = "did:plc:cccccccccccccccccccccccc" as Did;
const [CARD, NEW] = ["3jzfcijpj2z2a", "3jzfcijpj2z2b"];
const RIDERS = "riders.c.unset.test";
const card = (text: string) => ({ $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text } });
const uri = (owner: Did, rkey: string) => `at://${owner}/sh.unset.card/${rkey}`;
const pageOf = (owner: Did, more: object = {}) => ({
  $type: "sh.unset.actor.page",
  createdAt: "2026-12-02T00:00:00.000Z",
  cards: [{ uri: uri(owner, CARD) }],
  ...more,
});

/** One member and one community's Public tab, each with one card; `may` and `host` answer who may change which. */
function world({
  may = true,
  host = true,
  level = "public",
  more = {},
}: { may?: boolean; host?: boolean; level?: unknown; more?: object } = {}) {
  const repo = pageStore(pageOf(ME, { visibility: level, ...more }), { [CARD]: card("old") });
  const own = pageStore(null);
  const tab = pageStore(pageOf(GROUP, more), { [CARD]: card("old") });
  const asked: string[] = [];
  const app = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
      authorizer: {
        may: async (_did, action, resource) => {
          asked.push(`authorizer ${JSON.stringify([action, resource])}`);
          return may ? "allow" : "deny";
        },
      },
      cards: repo.repo,
      privateCards: own.repo,
      audiences: {
        publish: async () => true,
        withdraw: async () => true,
        expect: async () => true,
        picturesLeft: async () => ({}),
        lastTry: async () => ({ unfit: [], unread: [] }),
        run: async (_did, operation) => operation(),
        choose: async (_did, _visibility, change) => ({ kind: "done", value: await change() }),
        held: () => true,
      },
      communities: async () => ({ ok: true, community: { did: GROUP, handle: RIDERS } }),
      tabStore: async (member, group, name) => {
        asked.push(`host ${JSON.stringify([member, group, name])}`);
        return host ? { ok: true, value: tab.repo } : { ok: false, failure: "forbidden" };
      },
    }),
  );
  const save = (path: string) => async (documents: readonly object[]) => {
    const response = await app.handle(
      new Request(`http://backend${path}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: "Bearer token" },
        body: JSON.stringify({ documents }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return {
    asked,
    own,
    member: { store: repo, owner: ME, save: save("/me/page/documents") },
    community: { store: tab, owner: GROUP, save: save(`/communities/${RIDERS}/tabs/public/documents`) },
  };
}

const PAGES = ["member", "community"] as const;
const edit = { rkey: CARD, cid: "c", audience: "public", text: "new" };
const create = { rkey: "", cid: "", key: NEW, audience: "public", text: "new" };
const words = (value: unknown) => (value as ReturnType<typeof card> | undefined)?.content.text;

describe.each(PAGES)("a save of a %s's page", (which) => {
  test("over an older version of a card writes nothing of it, and saves the others", async () => {
    const { store, save } = world()[which];
    expect((await save([edit])).body).toMatchObject({ saved: [{ rkey: CARD, index: 0 }] });
    const { status, body } = await save([{ ...edit, text: "from an older window" }, create]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ conflicts: [{ rkey: CARD, index: 0 }], saved: [{ rkey: NEW, index: 1 }] });
    expect([words(store.cards.get(CARD)), words(store.cards.get(NEW))]).toEqual(["new", "new"]);
  });

  test("whose store takes nothing leaves cards and page as they were, and may be sent again", async () => {
    const { store, save } = world()[which];
    const before = store.page();
    store.controls.failWrites = true;
    expect((await save([edit, create])).body).toMatchObject({
      saved: [],
      unsaved: [
        { rkey: CARD, index: 0 },
        { rkey: "", index: 1 },
      ],
      stopped: "pds_unreachable",
    });
    expect([store.page(), store.keys(), words(store.cards.get(CARD))]).toEqual([before, [CARD], "old"]);
    store.controls.failWrites = false;
    expect((await save([edit, create])).body).toMatchObject({ saved: [{ rkey: CARD }, { rkey: NEW }] });
  });

  test("whose answer is lost is never called unsaved, and sent again it makes no second card", async () => {
    const { store, save } = world()[which];
    store.controls.loseAnswers = true;
    expect((await save([create])).body).toMatchObject({ saved: [], unsaved: [], conflicts: [{ rkey: "", index: 0 }] });
    store.controls.loseAnswers = false;
    expect((await save([create])).body).toMatchObject({ saved: [], conflicts: [{ rkey: "", index: 0 }] });
    expect(store.keys()).toEqual([CARD, NEW]);
    expect((store.page() as { cards: unknown[] }).cards).toHaveLength(2);
  });

  test("with a field of the wrong shape reaches no store", async () => {
    const { store, save } = world()[which];
    for (const broken of [
      { ...edit, text: 7 },
      { ...edit, cid: undefined },
      { ...edit, layout: { x: 0, y: 0, w: "wide", h: 1 } },
      { ...edit, surface: "glass" },
      { ...create, key: "../self" },
      { rkey: CARD, cid: "c", content: { kind: "links", items: "none" } },
    ])
      expect([400, 422]).toContain((await save([broken])).status);
    expect((await save([edit, edit])).status).toBe(400);
    expect(store.writes).toEqual([]);
  });

  test("keeps the look and everything else on the page that it does not name, broken entries included", async () => {
    const more = { style: { accent: "blue", tokens: { radius: "2" } }, title: 7, another: { app: "field" } };
    const broken = { uri: "not an address", theirs: true };
    const { store, owner, save } = world({ more })[which];
    const before = store.page() as { cards: object[] };
    before.cards.push(broken);
    expect((await save([create])).body).toMatchObject({ saved: [{ rkey: NEW }] });
    expect(store.page()).toEqual({ ...before, cards: [...before.cards, { uri: uri(owner, NEW) }] });
  });
});

describe("each page asks its own permission", () => {
  test("a member who may not change their profile saves nothing there, and no community is asked", async () => {
    const { member, asked } = world({ may: false });
    expect((await member.save([edit])).status).toBe(403);
    expect(member.store.writes).toEqual([]);
    expect(asked).toEqual([`authorizer ${JSON.stringify(["update", { kind: "profile", id: ME }])}`]);
  });

  test("a member the group host gives no write saves nothing on its tab, whatever they may do on their own page", async () => {
    const { community, member } = world({ host: false });
    expect((await community.save([edit])).status).toBe(403);
    expect(community.store.writes).toEqual([]);
    expect((await member.save([edit])).status).toBe(200);
  });

  test("the host is asked about this member and this tab at every save, and its answer opens no member's page", async () => {
    const { community, asked, member, own } = world();
    await community.save([edit]);
    await community.save([create]);
    expect(asked.filter((each) => each.startsWith("host"))).toEqual(
      Array.from({ length: 2 }, () => `host ${JSON.stringify([ME, GROUP, "public"])}`),
    );
    expect([...member.store.writes, ...own.writes]).toEqual([]);
  });
});

describe("a new card", () => {
  test.each(["followers", "friends", "chosen", "only-me", "signed-in", "a level nobody knows", 7])(
    "on a member's page for %p is made in their private space, and never sent to the repo",
    async (level) => {
      const { member, own } = world({ level });
      const audience = typeof level === "string" && level !== "a level nobody knows" ? level : "only-me";
      expect((await member.save([{ ...create, audience }])).body).toMatchObject({ saved: [{ rkey: NEW, index: 0 }] });
      expect(own.keys()).toEqual([NEW]);
      expect(member.store.writes).toEqual([]);
    },
  );

  test("on a page for everyone is made in the repo, and on a tab in the tab alone, with no level of its own", async () => {
    const { member, community, own } = world();
    for (const { save, store, owner } of [member, community]) {
      await save([create]);
      expect((store.page() as { cards: unknown[] }).cards.at(-1)).toEqual({ uri: uri(owner, NEW) });
    }
    expect(own.writes).toEqual([]);
  });

  test("whose editor names no audience, or a narrower one than the page's, is not made: the member is asked", async () => {
    const { member, own } = world();
    for (const audience of [undefined, "only-me", "followers"])
      expect((await member.save([{ ...create, audience }])).body).toMatchObject({
        saved: [],
        refused: [{ rkey: "", index: 0, code: "audience_widened" }],
      });
    expect([...member.store.writes, ...own.writes]).toEqual([]);
  });
});
