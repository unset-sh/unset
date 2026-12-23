import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { LIST_RECORDS } from "./space-index.ts";
import { createCommunityTabs, GET_SPACE_BLOB, tabSpace } from "./tabs.ts";

const HOST = "did:web:groups.unset.test";
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const NOTE = `at://${GROUP}/${CARD_COLLECTION}/3jzfcijpj2z2a`;

const inSpace = (tab: "public" | "members", repo: string, collection: string, rkey: string, value: unknown) => ({
  uri: `${tabSpace(GROUP, tab)}/${repo}/${collection}/${rkey}`,
  repo,
  value,
  cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi",
});
const page = { $type: PAGE_COLLECTION, cards: [{ uri: NOTE }] };
const note = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });

/** `ungranted`: the methods the member's sign-in holds no rpc scope for, which their PDS will not sign. */
function tabs(host: (query: URLSearchParams) => Response, ungranted: readonly string[] = []) {
  const asked: { auth: string | null; query: URLSearchParams }[] = [];
  const signed: string[] = [];
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(ME);
    let refused = false;
    const agent = {
      com: {
        atproto: {
          server: {
            getServiceAuth: async (params: { aud: string; lxm: string }) => {
              refused = ungranted.includes(params.lxm);
              return { data: { token: `member-${params.aud}-${params.lxm}` } };
            },
          },
        },
      },
    };
    const value = await op(agent as never, undefined as never);
    return refused ? { kind: "scope_missing" } : { kind: "ok", value };
  }) as PdsCall;
  const identity = {
    signServiceJwt: async ({ aud, lxm }: { aud: string; lxm: string }) => {
      signed.push(lxm);
      return `unset-${aud}-${lxm}`;
    },
  } as unknown as ServiceIdentity;
  const read = createCommunityTabs({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    identity,
    pdsCall,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.pathname).toBe(`/xrpc/${LIST_RECORDS}`);
      asked.push({ auth: new Headers(init?.headers).get("authorization"), query: url.searchParams });
      return host(url.searchParams);
    },
  });
  return { read, asked, signed };
}

describe("a community's tabs", () => {
  test("Public is read as unset, and only the group's own records count", async () => {
    const { read, asked } = tabs((query) =>
      Response.json({
        records:
          query.get("collection") === PAGE_COLLECTION
            ? [inSpace("public", GROUP, PAGE_COLLECTION, "self", page)]
            : [
                inSpace("public", ME, CARD_COLLECTION, "3jzfcijpj2z2a", note("Not theirs.")),
                inSpace("public", GROUP, CARD_COLLECTION, "3jzfcijpj2z2a", note("Welcome.")),
              ],
      }),
    );
    expect(await read(GROUP, { tab: "public" })).toEqual({
      ok: true,
      value: [{ sourceUri: NOTE, kind: "text", text: "Welcome." }],
    });
    expect(asked.map(({ auth }) => auth)).toEqual([
      `Bearer unset-${HOST}-${LIST_RECORDS}`,
      `Bearer unset-${HOST}-${LIST_RECORDS}`,
    ]);
    expect(asked[0]?.query.get("space")).toBe(`at:space/${GROUP}/sh.unset.community/public`);
  });

  test("Members is read as the member, and the host's refusal is forbidden", async () => {
    const { read, asked, signed } = tabs(() => Response.json({ error: "NotAuthorized" }, { status: 401 }));
    expect(await read(GROUP, { tab: "members", member: ME })).toEqual({ ok: false, failure: "forbidden" });
    expect(signed).toEqual([]);
    expect(asked[0]?.auth).toBe(`Bearer member-${HOST}-${LIST_RECORDS}`);
    expect(asked[0]?.query.get("space")).toBe(`at:space/${GROUP}/sh.unset.community/members`);
  });

  test("a tab whose space was never made is empty, and a host that is down is unreachable", async () => {
    expect(
      await tabs(() => Response.json({ error: "NotFound" }, { status: 400 })).read(GROUP, { tab: "public" }),
    ).toEqual({ ok: true, value: [] });
    expect(await tabs(() => new Response("", { status: 502 })).read(GROUP, { tab: "public" })).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
  });

  test.each([
    ["a later page of its first list", (query: URLSearchParams) => query.has("cursor")],
    ["a list after its first", (query: URLSearchParams) => query.get("collection") === CARD_COLLECTION],
  ])("a space that goes at %s fails the tab, and is not an empty one", async (_when, gone) => {
    const { read } = tabs((query) =>
      gone(query)
        ? Response.json({ error: "NotFound" }, { status: 400 })
        : Response.json({
            records: [inSpace("public", GROUP, PAGE_COLLECTION, "self", page)],
            ...(gone(new URLSearchParams("cursor=next")) ? { cursor: "next" } : {}),
          }),
    );
    expect(await read(GROUP, { tab: "public" })).toEqual({ ok: false, failure: "failed" });
  });

  test("Members asks a member signed in before unset read tab pictures to sign in again", async () => {
    const empty = () => Response.json({ records: [] });
    expect(await tabs(empty, [GET_SPACE_BLOB]).read(GROUP, { tab: "members", member: ME })).toEqual({
      ok: false,
      failure: "scope_missing",
    });
    expect(await tabs(empty).read(GROUP, { tab: "members", member: ME })).toEqual({ ok: true, value: [] });
    expect(await tabs(empty, [GET_SPACE_BLOB]).read(GROUP, { tab: "public" })).toEqual({ ok: true, value: [] });
  });
});
