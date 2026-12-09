import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../domains/identity/index.ts";
import { CARD_COLLECTION } from "../../../domains/profile/public-page.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import type { ActAsGroup } from "./as-group.ts";
import { createTabStore, tabPolicy } from "./tab-store.ts";
import { tabSpace } from "./tabs.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const SPACE = tabSpace(GROUP, "public");

const pdsCall = (async (_ctx, _did, op) => {
  const agent = { com: { atproto: { server: { getServiceAuth: async () => ({ data: { token: "member-jwt" } }) } } } };
  return { kind: "ok", value: await op(agent as never) };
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
    const fetchHandler = async (path: string, init: RequestInit) => {
      const nsid = path.replace("/xrpc/", "");
      const body = JSON.parse(String(init.body));
      calls.push([token, nsid, body]);
      return answer(token, nsid, body);
    };
    return { ok: true, value: { fetchHandler } };
  };
  return { asGroup, calls };
}

describe("a community tab as its admins edit it", () => {
  test("a member the host lets write nothing there is refused", async () => {
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      pdsCall,
      fetch: index({}),
      asGroup: async () => ({ ok: false, failure: "forbidden" }),
    });
    expect(await store(ME, GROUP, "public")).toEqual({ ok: false, failure: "forbidden" });
  });

  test("cards are read from the index, with their CIDs", async () => {
    const { asGroup } = host();
    const store = createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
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
});
