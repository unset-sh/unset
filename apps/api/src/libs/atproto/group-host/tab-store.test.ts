import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { sessionOver } from "../pds/test-session.ts";
import type { ActAsGroup } from "./as-group.ts";
import { tabPolicy } from "./tab-policy.ts";
import { createTabStore } from "./tab-store.ts";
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

  test("an editor of Members signed in before unset read tab pictures is asked to sign in again", async () => {
    const stale = (async (_ctx, _did, op) => {
      let lxm = "";
      const getServiceAuth = async (params: { lxm: string }) => {
        lxm = params.lxm;
        return { data: { token: "member-jwt" } };
      };
      const value = await op({ com: { atproto: { server: { getServiceAuth } } } } as never, undefined as never);
      return lxm === GET_SPACE_BLOB ? { kind: "scope_missing" } : { kind: "ok", value };
    }) as PdsCall;
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      stillHeld: async () => true,
      pdsCall: stale,
      fetch: index({}),
      asGroup: async () => ({ ok: true, value: { fetchHandler: async () => Response.json({}) } }),
    });
    expect(await store(ME, GROUP, "members")).toEqual({ ok: false, failure: "scope_missing" });
    expect((await store(ME, GROUP, "public")).ok).toBe(true);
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

  /** The Public tab's policy from before it held `without`, and before its admins closed it to visitors. */
  const earlier = (without: readonly string[]) => {
    const current = tabPolicy(GROUP, "public");
    const [admins] = current.grants;
    const permissions = admins?.permissions?.map((edits) =>
      without.reduce((left, collection) => left.replace(`&collection=${collection}`, ""), edits),
    );
    const grants = [
      { role: "guide", read: true },
      { ...admins, permissions },
    ];
    return { closed: { ...current, publicRead: false, grants }, now: { ...current, publicRead: false } };
  };
  const refusing = (policy: unknown, until: number) =>
    host((token, nsid) => {
      if (nsid.startsWith("com.atproto.space.getSpace")) return Response.json({ space: SPACE, policy });
      if (nsid !== "com.atproto.space.applyWrites") return Response.json({});
      return token < until
        ? Response.json({ error: "InsufficientScope" }, { status: 403 })
        : Response.json({ results: [{ uri: `${SPACE}/${GROUP}/${CARD_COLLECTION}/3jzfcijpj2z2a`, cid: CID }] });
    });
  const write = { op: "create", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2a", record: { text: "hi" } } as const;
  const methods = (calls: readonly (readonly [number, string, unknown])[]) =>
    calls.map(([token, nsid]) => [token, nsid.replace("com.atproto.space.", "").replace(/\?.*/, "")]);

  test.each([
    ["join forms", ["sh.unset.community.joinForm"]],
    ["pictures", ["sh.unset.community.joinForm", IMAGE_COLLECTION]],
  ])(
    "a space made before %s gains their writes and keeps who reads it, then the writes go again",
    async (_, without) => {
      const { closed, now } = earlier(without);
      const { asGroup, calls } = refusing(closed, 2);
      const repo = await store(asGroup);
      if (!repo.ok) throw new Error("expected a store");
      expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({
        ok: true,
        records: [{ rkey: "3jzfcijpj2z2a", cid: CID }],
      });
      expect(methods(calls)).toEqual([
        [1, "applyWrites"],
        [1, "getSpace"],
        [1, "updateSpace"],
        [2, "applyWrites"],
      ]);
      expect(calls[2]?.[2]).toEqual({ space: SPACE, policy: { ...now, grants: [closed.grants[0], ...now.grants] } });
    },
  );

  test.each([
    ["that already lets admins write all of it", tabPolicy(GROUP, "public")],
    ["whose admins took the writes away", { ...tabPolicy(GROUP, "public"), grants: [{ role: "admin", read: true }] }],
    ["of a kind unset does not know", { $type: "org.example.policy", grants: tabPolicy(GROUP, "public").grants }],
    ["it does not get to see", undefined],
  ])("a refused save leaves a policy %s as it is", async (_, policy) => {
    const { asGroup, calls } = refusing(policy, Number.POSITIVE_INFINITY);
    const repo = await store(asGroup);
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({ ok: false, failure: "failed" });
    expect(methods(calls)).toEqual([
      [1, "applyWrites"],
      [1, "getSpace"],
    ]);
  });

  test("a second refusal after the policy is put on is the save's failure, not a loop", async () => {
    const { asGroup, calls } = refusing(earlier([IMAGE_COLLECTION, "sh.unset.community.joinForm"]).closed, 9);
    const repo = await store(asGroup);
    if (!repo.ok) throw new Error("expected a store");
    expect(await repo.value.applyWrites(GROUP, [write], "space")).toEqual({ ok: false, failure: "failed" });
    expect(methods(calls).filter(([, method]) => method === "updateSpace")).toHaveLength(1);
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
    ["a refused write", {}, 1, ["applyWrites", "getSpace"]],
    ["the policy", {}, 2, ["applyWrites", "getSpace", "updateSpace"]],
  ] as const)("a turn lost once %s was sent stops the save there", async (_when, cards, held, sent) => {
    // An older policy, so a refused save is one that widens it (tab-policy.ts).
    const { asGroup, calls } = refusing(earlier([IMAGE_COLLECTION, "sh.unset.community.joinForm"]).closed, 9);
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
