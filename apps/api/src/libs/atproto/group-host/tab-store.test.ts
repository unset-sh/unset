import { describe, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { inChangeTime } from "../../../shared/change-time.ts";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { sessionOver } from "../pds/test-session.ts";
import type { ActAsGroup } from "./as-group.ts";
import { saveOwnedDocuments } from "../../../shared/documents/own-documents.ts";
import { tabPolicy } from "./tab-policy.ts";
import { createTabStore } from "./tab-store.ts";
import { LIST_RECORDS } from "./space-index.ts";
import { GET_SPACE_BLOB, tabSpace } from "./tabs.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const SPACE = tabSpace(GROUP, "public");

const pdsCall = (async (_ctx, _did, op) => {
  const agent = { com: { atproto: { server: { getServiceAuth: async () => ({ data: { token: "member-jwt" } }) } } } };
  return { kind: "ok", value: await op(agent as never, undefined as never) };
}) as PdsCall;

/** The host's index: `space` lists `cards`, or is not there. */
const index = (cards: Record<string, unknown> | null) => async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (cards === null) return Response.json({ error: "NotFound" }, { status: 400 });
  const collection = url.searchParams.get("collection");
  const records =
    collection === CARD_COLLECTION
      ? Object.entries(cards).map(([rkey, value]) => ({
          uri: `${SPACE}/${GROUP}/${CARD_COLLECTION}/${rkey}`,
          repo: GROUP,
          cid: CID,
          value,
        }))
      : [];
  return Response.json({ records });
};

/** Each token the host gives, and what was called with it. */
function host(answer: (token: number, nsid: string, body: unknown) => Response = () => Response.json({})) {
  const calls: [number, string, unknown][] = [];
  let tokens = 0;
  const asGroup: ActAsGroup = async (member, group, space) => {
    expect([member, group, space]).toEqual([ME, GROUP, SPACE]);
    const token = ++tokens;
    const session = sessionOver(async ({ pathname }, init) => {
      const nsid = pathname.replace("/xrpc/", "");
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : init.body;
      calls.push([token, nsid, body]);
      return answer(token, nsid, body);
    });
    return { ok: true, value: session };
  };
  return { asGroup, calls };
}

describe("a community tab as its admins edit it", () => {
  test("a member the host lets write nothing there is refused", async () => {
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall,
      fetch: index({}),
      asGroup: async () => ({ ok: false, failure: "forbidden" }),
    });
    expect(await store(ME, GROUP, "public")).toEqual({ ok: false, failure: "forbidden" });
  });

  test.each([
    [GET_SPACE_BLOB, "opens, since no picture's file is read to edit"],
    [LIST_RECORDS, "asks to sign in again"],
  ])("Members for an editor whose sign-in does not cover %s %s", async (uncovered) => {
    const memberAsked: string[] = [];
    const narrow = (async (_ctx, _did, op) => {
      let lxm = "";
      const getServiceAuth = async (params: { lxm: string }) => {
        lxm = params.lxm;
        memberAsked.push(lxm);
        return { data: { token: "member-jwt" } };
      };
      const value = await op({ com: { atproto: { server: { getServiceAuth } } } } as never, undefined as never);
      return lxm === uncovered ? { kind: "scope_missing" } : { kind: "ok", value };
    }) as PdsCall;
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall: narrow,
      fetch: index({}),
      asGroup: async () => ({ ok: true, value: { fetchHandler: async () => Response.json({}) } }),
    });
    const opened = await store(ME, GROUP, "members");
    if (uncovered === GET_SPACE_BLOB) expect(opened.ok).toBe(true);
    else expect(opened).toEqual({ ok: false, failure: "scope_missing" });
    expect(memberAsked).toEqual([LIST_RECORDS]);
  });

  test("cards are read from the index, with their CIDs", async () => {
    const { asGroup } = host();
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall,
      fetch: index({ "3jzfcijpj2z2a": { text: "hi" } }),
      asGroup,
    });
    const repo = await store(ME, GROUP, "public");
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.loadCard(GROUP, "3jzfcijpj2z2a")).toEqual({ ok: true, value: { text: "hi" }, cid: CID });
    expect(await repo.value.loadCard(GROUP, "3jzfcijpj2z2b")).toEqual({ ok: false, failure: "not_found" });
  });

  /** A store whose host answers each list of the tab's pictures with `pictures`, and how often it was asked for one. */
  const withPictures = async (pictures: (signal: AbortSignal | null | undefined) => Response | Promise<Response>) => {
    let lists = 0;
    const opened = await createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall,
      fetch: (input, init) => {
        const query = new URL(input instanceof Request ? input.url : input).searchParams;
        if (query.get("collection") !== IMAGE_COLLECTION) return index({ "3jzfcijpj2z2a": { text: "hi" } })(input);
        lists += 1;
        return Promise.resolve(pictures(init?.signal ?? (input instanceof Request ? input.signal : undefined)));
      },
      asGroup: host().asGroup,
    })(ME, GROUP, "public");
    if (!opened.ok) throw new Error("expected a store");
    return { list: () => opened.value.listRecords(GROUP, IMAGE_COLLECTION), lists: () => lists };
  };
  const PICTURE = { uri: `${SPACE}/${GROUP}/${IMAGE_COLLECTION}/3jzfcijpj2z2i`, repo: GROUP, cid: CID, value: {} };

  test("a tab's pictures are asked for by the first who needs them, once for everyone", async () => {
    const { list, lists } = await withPictures(() => Response.json({ records: [PICTURE] }));
    expect(lists()).toBe(0);
    const found = { ok: true, records: [{ rkey: "3jzfcijpj2z2i", cid: CID, value: {} }] } as const;
    expect(await Promise.all([list(), list()])).toEqual([found, found]);
    expect(await list()).toEqual(found);
    expect(lists()).toBe(1);
  });

  test.each([
    ["does not answer", () => new Response("", { status: 502 }), "pds_unreachable"],
    ["refuses", () => Response.json({ error: "NotAuthorized" }, { status: 401 }), "failed"],
    ["no longer has the space", () => Response.json({ error: "NotFound" }, { status: 400 }), "failed"],
    ["never ends the list", () => Response.json({ records: [PICTURE], cursor: "again" }), "failed"],
  ] as const)("when the host %s, the pictures are a failure and not none", async (_what, answer, failure) => {
    const { list } = await withPictures(answer);
    expect(await list()).toEqual({ ok: false, failure });
    expect(await list()).toEqual({ ok: false, failure });
  });

  test("a list of pictures the host holds up ends with the change it is for", async () => {
    const { list } = await withPictures((signal) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      signal?.addEventListener("abort", () => reject(new Error("cut off")));
      return promise;
    });
    const begun = performance.now();
    expect(await inChangeTime(list, 100)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(performance.now() - begun).toBeLessThan(5_000);
  });

  test("the first save makes the space under its policy, then writes as the group with a new token", async () => {
    const { asGroup, calls } = host((_token, nsid) =>
      nsid === "com.atproto.space.applyWrites"
        ? Response.json({ results: [{ uri: `${SPACE}/${GROUP}/${CARD_COLLECTION}/3jzfcijpj2z2a`, cid: CID }] })
        : Response.json({ space: SPACE }),
    );
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall,
      fetch: index(null),
      asGroup,
    });
    const repo = await store(ME, GROUP, "public");
    if (!repo.ok) throw new Error("expected a store");
    const write = { op: "create", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2a", record: { text: "hi" } } as const;
    expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({
      ok: true,
      records: [{ rkey: "3jzfcijpj2z2a", cid: CID }],
    });
    expect(calls).toEqual([
      [
        1,
        "com.atproto.space.createSpace",
        { spaceType: "sh.unset.community", skey: "public", policy: tabPolicy(GROUP, "public") },
      ],
      [
        2,
        "com.atproto.space.applyWrites",
        {
          space: SPACE,
          repo: GROUP,
          writes: [
            {
              $type: "com.atproto.space.applyWrites#create",
              collection: CARD_COLLECTION,
              rkey: "3jzfcijpj2z2a",
              value: { text: "hi" },
            },
          ],
        },
      ],
    ]);
  });

  const store = (asGroup: ActAsGroup, cards: Record<string, unknown> | null = {}) =>
    createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall,
      fetch: index(cards),
      asGroup,
    })(ME, GROUP, "public");
  const BLOB = { $type: "blob", ref: { $link: CID }, mimeType: "image/webp", size: 3 } as const;
  const WEBP = new Uint8Array([1, 2, 3]);

  test("a tab's policy lets admins write its pictures' records", () => {
    expect(JSON.stringify(tabPolicy(GROUP, "members"))).toContain(`collection=${IMAGE_COLLECTION}`);
  });

  test("each tab is read by its role and every role above it, and only admins write it as the group", () => {
    const edits = (tab: string, extra = "") =>
      `space:sh.unset.community?authority=${GROUP}&skey=${tab}&collection=sh.unset.actor.page` +
      `&collection=${CARD_COLLECTION}&collection=${IMAGE_COLLECTION}${extra}&action=create&action=update&action=delete`;
    expect(tabPolicy(GROUP, "public")).toEqual({
      $type: "org.atgrp.policy",
      publicRead: true,
      grants: [
        { role: "admin", read: true, permissions: [edits("public", "&collection=sh.unset.community.joinForm")] },
      ],
    });
    expect(tabPolicy(GROUP, "members")).toEqual({
      $type: "org.atgrp.policy",
      publicRead: false,
      grants: [
        { role: "member", read: true },
        { role: "admin", read: true, permissions: [edits("members")] },
      ],
    });
    expect(tabPolicy(GROUP, "admins")).toEqual({
      $type: "org.atgrp.policy",
      publicRead: false,
      grants: [{ role: "admin", read: true, permissions: [edits("admins")] }],
    });
  });

  test("a picture is uploaded as the group, with the token for the tab", async () => {
    const { asGroup, calls } = host((_token, nsid) =>
      nsid === "com.atproto.repo.uploadBlob" ? Response.json({ blob: BLOB }) : Response.json({}),
    );
    const repo = await store(asGroup);
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.uploadPicture(GROUP, WEBP)).toEqual({ ok: true, file: BLOB });
    expect(calls).toEqual([[1, "com.atproto.repo.uploadBlob", WEBP]]);
  });

  test("the host's daily picture limit, or a file over its size, is said as the limit", async () => {
    for (const [error, status] of [
      ["RateLimitExceeded", 429],
      ["BlobTooLarge", 400],
    ] as const) {
      const { asGroup } = host(() => Response.json({ error }, { status }));
      const repo = await store(asGroup);
      if (!repo.ok) throw new Error("expected a store");
      expect(await repo.value.uploadPicture(GROUP, WEBP)).toEqual({ ok: false, code: "image_limit" });
    }
  });

  test("a host that is down, or refuses the token, is a store failure", async () => {
    const down = host(() => Response.json({}, { status: 502 }));
    const repo = await store(down.asGroup);
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.uploadPicture(GROUP, WEBP)).toEqual({ ok: false, failure: "pds_unreachable" });
    const refused = host(() => Response.json({ error: "InsufficientScope" }, { status: 403 }));
    const again = await store(refused.asGroup);
    if (!again.ok) throw new Error("expected a store");
    expect(await again.value.uploadPicture(GROUP, WEBP)).toEqual({ ok: false, failure: "failed" });
  });

  const refusing = () =>
    host((_token, nsid) =>
      nsid === "com.atproto.space.applyWrites"
        ? Response.json({ error: "InsufficientScope" }, { status: 403 })
        : Response.json({}),
    );
  const write = { op: "create", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2a", record: { text: "hi" } } as const;

  test("a save the space's policy refuses is the save's failure, and neither reads nor writes the policy", async () => {
    const { asGroup, calls } = refusing();
    const repo = await store(asGroup);
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({ ok: false, failure: "failed" });
    expect(calls.map(([token, nsid]) => [token, nsid])).toEqual([[1, "com.atproto.space.applyWrites"]]);
  });

  test("after a commit with no clear answer, a card it did not have before is not said to be missing", async () => {
    const { asGroup } = host(() => Response.json({}, { status: 500 }));
    const repo = await store(asGroup);
    if (!repo.ok) throw new Error("expected a store");
    const write = { op: "create", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2a", record: { text: "hi" } } as const;
    expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({ ok: false, failure: "unconfirmed" });
    expect(await repo.value.loadCard(GROUP, "3jzfcijpj2z2a")).toEqual({ ok: false, failure: "failed" });
  });

  test.each([
    ["nothing", null, 0, []],
    ["the space", null, 1, ["createSpace"]],
  ] as const)("a turn lost once %s was sent stops the save there", async (_when, cards, held, sent) => {
    const { asGroup, calls } = refusing();
    let asked = 0;
    const repo = await createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => (asked += 1) <= held,
      pdsCall,
      fetch: index(cards),
      asGroup,
    })(ME, GROUP, "public");
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(calls.map(([, nsid]) => nsid.replace("com.atproto.space.", ""))).toEqual([...sent]);
  });
});

describe("two saves of one tab at the same time", () => {
  const [ONE, TWO] = ["3jzfcijpj2z2a", "3jzfcijpj2z2b"];
  const NOW = "2026-12-22T00:00:00.000Z";
  const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });
  type Write = { $type: string; collection: string; rkey: string; value?: unknown };

  /** A host that holds one tab. As the real one, it makes each write it is sent, whatever its writer had read. */
  function tabHost() {
    const held = new Map<string, { value: unknown; cid: string }>();
    const keep = (collection: string, rkey: string, value: unknown) =>
      recordCid(value as Record<string, unknown>).then((cid) => held.set(`${collection}/${rkey}`, { value, cid }));
    const uri = (key: string) => `${SPACE}/${GROUP}/${key}`;
    const asGroup: ActAsGroup = async () => ({
      ok: true,
      value: sessionOver(async (_url, init) => {
        const { writes } = JSON.parse(init.body as string) as { writes: Write[] };
        const results = [];
        for (const { $type, collection, rkey, value } of writes) {
          if ($type.endsWith("#delete")) held.delete(`${collection}/${rkey}`);
          else await keep(collection, rkey, value);
          results.push({ uri: uri(`${collection}/${rkey}`), cid: held.get(`${collection}/${rkey}`)?.cid });
        }
        return Response.json({ results });
      }),
    });
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall,
      fetch: async (input) => {
        const query = new URL(input instanceof Request ? input.url : input).searchParams;
        const [collection, one] = [query.get("collection"), query.get("uri")];
        const records = [...held].filter(([key]) =>
          one === null ? key.startsWith(`${collection}/`) : uri(key) === one,
        );
        return Response.json({ records: records.map(([key, record]) => ({ uri: uri(key), repo: GROUP, ...record })) });
      },
      asGroup,
    });
    const open = async () => {
      const repo = await store(ME, GROUP, "public");
      if (!repo.ok) throw new Error("expected a store");
      return repo.value;
    };
    const at = (key: string) => held.get(`${CARD_COLLECTION}/${key}`);
    const words = (key: string) => (at(key)?.value as ReturnType<typeof card> | undefined)?.content.text;
    const listed = () =>
      ((held.get("sh.unset.actor.page/self")?.value as { cards: { uri: string }[] } | undefined)?.cards ?? []).map(
        ({ uri: named }) => named.split("/").at(-1),
      );
    return { open, keep, words, listed, cid: (key: string) => at(key)?.cid ?? "" };
  }
  const withCard = async () => {
    const host = tabHost();
    await host.keep(CARD_COLLECTION, ONE, card("Opened"));
    const cards = [{ uri: `at://${GROUP}/${CARD_COLLECTION}/${ONE}` }];
    await host.keep("sh.unset.actor.page", "self", { $type: "sh.unset.actor.page", createdAt: NOW, cards });
    return host;
  };

  test("in turn, as unset makes them, the second is told that the card changed and writes nothing", async () => {
    const host = await withCard();
    const cid = host.cid(ONE);
    const save = async (text: string) => saveOwnedDocuments(await host.open(), GROUP, [{ rkey: ONE, cid, text }], NOW);
    expect((await save("First")).saved).toHaveLength(1);
    expect(await save("Second")).toMatchObject({ saved: [], conflicts: [{ rkey: ONE, index: 0 }] });
    expect(host.words(ONE)).toBe("First");
  });

  test("when another app writes between a save's read and its write, the later write stands and nobody is told", async () => {
    const host = await withCard();
    const [first, second] = [await host.open(), await host.open()];
    const cid = host.cid(ONE);
    const both = [
      await saveOwnedDocuments(first, GROUP, [{ rkey: ONE, cid, text: "First" }], NOW),
      await saveOwnedDocuments(second, GROUP, [{ rkey: ONE, cid, text: "Second" }], NOW),
    ];
    expect(both.map(({ saved, conflicts }) => [saved.length, conflicts.length])).toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect(host.words(ONE)).toBe("Second");
  });

  test("a card such a write adds is kept, but the page the later one writes no longer lists it", async () => {
    const host = await withCard();
    const [first, second] = [await host.open(), await host.open()];
    const cid = host.cid(ONE);
    await saveOwnedDocuments(first, GROUP, [{ rkey: "", cid: "", key: TWO, text: "Added" }], NOW);
    expect(host.listed()).toEqual([ONE, TWO]);
    const layout = { x: 0, y: 0, w: 2, h: 2 };
    await saveOwnedDocuments(second, GROUP, [{ rkey: ONE, cid, place: true, layout }], NOW);
    expect(host.listed()).toEqual([ONE]);
    expect(host.words(TWO)).toBe("Added");
  });
});
