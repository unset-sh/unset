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

/** The collection a call to the host names, by itself or in the URI of the one record it asks for. */
const collectionOf = (query: URLSearchParams) => query.get("collection") ?? query.get("uri")?.split("/").at(-2);

/** `ungranted`: the methods the member's sign-in holds no rpc scope for, which their PDS will not sign. */
function tabs(host: (query: URLSearchParams) => Response | Promise<Response>, ungranted: readonly string[] = []) {
  const asked: { auth: string | null; query: URLSearchParams }[] = [];
  const signed: string[] = [];
  /** The methods the member's server was asked to sign for. */
  const memberAsked: string[] = [];
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(ME);
    let refused = false;
    const agent = {
      com: {
        atproto: {
          server: {
            getServiceAuth: async (params: { aud: string; lxm: string }) => {
              memberAsked.push(params.lxm);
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
  return { read, asked, signed, memberAsked };
}

describe("a community's tabs", () => {
  test("Public is read as unset, and only the group's own records count", async () => {
    const { read, asked } = tabs((query) =>
      Response.json({
        records:
          collectionOf(query) === PAGE_COLLECTION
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

  test.each([
    ["taken off the community", { error: "NotAuthorized" }, 401, "forbidden"],
    ["left without an answer", {}, 502, "host_unreachable"],
  ] as const)("a member %s between the page and its cards gets neither", async (_how, body, status, failure) => {
    const { read } = tabs((query) =>
      collectionOf(query) === PAGE_COLLECTION
        ? Response.json({ records: [inSpace("members", GROUP, PAGE_COLLECTION, "self", page)] })
        : Response.json(body, { status }),
    );
    expect(await read(GROUP, { tab: "members", member: ME })).toEqual({ ok: false, failure });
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

  test("the page and the cards are asked for side by side, and neither is shown without the other", async () => {
    const both = Promise.withResolvers<void>();
    const answers = (failing?: string) => async (query: URLSearchParams) => {
      const collection = collectionOf(query);
      if (collection === CARD_COLLECTION) both.resolve();
      // The page is answered only once the cards are asked for too.
      else await both.promise;
      if (collection === failing) return new Response("", { status: 503 });
      const [rkey, value] = collection === PAGE_COLLECTION ? ["self", page] : ["3jzfcijpj2z2a", note("Welcome.")];
      return Response.json({ records: [inSpace("public", GROUP, collection ?? "", rkey, value)] });
    };
    expect(await tabs(answers()).read(GROUP, { tab: "public" })).toMatchObject({
      ok: true,
      value: [{ text: "Welcome." }],
    });
    for (const failing of [PAGE_COLLECTION, CARD_COLLECTION])
      expect(await tabs(answers(failing)).read(GROUP, { tab: "public" })).toEqual({
        ok: false,
        failure: "host_unreachable",
      });
  });

  test.each([
    ["a later page of its first list", (query: URLSearchParams) => query.has("cursor")],
    ["a list after its first", (query: URLSearchParams) => collectionOf(query) === CARD_COLLECTION],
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

  test("a list the host never ends fails the tab: it is not shown, or saved over, as if that were all", async () => {
    let page_ = 0;
    const { read } = tabs((query) => {
      const collection = collectionOf(query) ?? "";
      if (collection === PAGE_COLLECTION)
        return Response.json({ records: [inSpace("public", GROUP, PAGE_COLLECTION, "self", page)] });
      page_ += 1;
      const records = [inSpace("public", GROUP, collection, "3jzfcijpj2z2a", note("Welcome."))];
      return Response.json({ records, cursor: `page-${page_}` });
    });
    expect(await read(GROUP, { tab: "public" })).toEqual({ ok: false, failure: "failed" });
    expect(page_).toBeGreaterThan(1);
  });

  test("a tab opens however many pages other apps keep in its space", async () => {
    const { read } = tabs((query) => {
      if (query.get("collection") === PAGE_COLLECTION)
        return Response.json({ records: [inSpace("public", GROUP, PAGE_COLLECTION, "other", {})], cursor: "more" });
      const record =
        collectionOf(query) === PAGE_COLLECTION
          ? inSpace("public", GROUP, PAGE_COLLECTION, "self", page)
          : inSpace("public", GROUP, CARD_COLLECTION, "3jzfcijpj2z2a", note("Welcome."));
      return Response.json({ records: [record] });
    });
    expect(await read(GROUP, { tab: "public" })).toMatchObject({ ok: true, value: [{ text: "Welcome." }] });
  });

  test.each([0, 1, 12, 100])("a tab of %i cards is read without a call for each of them", async (count) => {
    const digits = "234567abcdefghijklmnopqrstuvwxyz";
    const rkeys = Array.from({ length: count }, (_, at) => `3jzfcijpj2${digits[at >> 5]}${digits[at & 31]}a`);
    const cards = rkeys.map((rkey) => ({ uri: `at://${GROUP}/${CARD_COLLECTION}/${rkey}` }));
    const stored = rkeys.map((rkey) => inSpace("public", GROUP, CARD_COLLECTION, rkey, note(rkey)));
    const { read, asked } = tabs((query) => {
      if (collectionOf(query) === PAGE_COLLECTION)
        return Response.json({ records: [inSpace("public", GROUP, PAGE_COLLECTION, "self", { ...page, cards })] });
      // As the host does (group-host 0.13.0, index_api.rs), a full page names a next one also when nothing is left.
      const [from, limit] = [Number(query.get("cursor") ?? 0), Number(query.get("limit"))];
      const records = stored.slice(from, from + limit);
      return Response.json({ records, ...(records.length === limit ? { cursor: String(from + limit) } : {}) });
    });
    const shown = await read(GROUP, { tab: "public" });
    expect(shown.ok && shown.value.length).toBe(count);
    expect(asked.length).toBeLessThanOrEqual(3);
  });

  test("Members opens, pictures and all, for a sign-in that cannot ask for the pictures' files", async () => {
    const uri = `at://${GROUP}/sh.unset.embed.image/3jzfcijpj2z2i`;
    const image = { uri, cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi" };
    const content = { $type: "sh.unset.md.defs#document", text: `Hi ![](${uri})`, images: [{ image, alt: "" }] };
    const withPicture = (query: URLSearchParams) =>
      Response.json({
        records:
          collectionOf(query) === PAGE_COLLECTION
            ? [inSpace("members", GROUP, PAGE_COLLECTION, "self", page)]
            : [inSpace("members", GROUP, CARD_COLLECTION, "3jzfcijpj2z2a", { $type: CARD_COLLECTION, content })],
      });
    const pictured = tabs(withPicture, [GET_SPACE_BLOB]);
    expect(await pictured.read(GROUP, { tab: "members", member: ME })).toMatchObject({
      ok: true,
      value: [{ kind: "text", images: [{ image }] }],
    });
    const empty = tabs(() => Response.json({ records: [] }), [GET_SPACE_BLOB]);
    expect(await empty.read(GROUP, { tab: "members", member: ME })).toEqual({ ok: true, value: [] });
    // Nor is the member's server asked about pictures ahead of one.
    expect([pictured.memberAsked, empty.memberAsked]).toEqual([[LIST_RECORDS], [LIST_RECORDS]]);
  });

  test("Members asks a member whose sign-in cannot list the tab to sign in again", async () => {
    const { read, asked } = tabs(() => Response.json({ records: [] }), [LIST_RECORDS]);
    expect(await read(GROUP, { tab: "members", member: ME })).toEqual({ ok: false, failure: "scope_missing" });
    expect(asked).toEqual([]);
    expect((await read(GROUP, { tab: "public" })).ok).toBe(true);
  });

  /** A tab's page as another app wrote it, with one card named `level`, beside one that names none. */
  const written = (more: object, entry: object) => (query: URLSearchParams) => {
    const other = `at://${GROUP}/${CARD_COLLECTION}/3jzfcijpj2z2b`;
    const stored = { ...page, ...more, cards: [{ uri: NOTE, ...entry }, { uri: other }] };
    const records =
      collectionOf(query) === PAGE_COLLECTION
        ? [inSpace("public", GROUP, PAGE_COLLECTION, "self", stored)]
        : [
            inSpace("public", GROUP, CARD_COLLECTION, "3jzfcijpj2z2a", note("Marked.")),
            inSpace("public", GROUP, CARD_COLLECTION, "3jzfcijpj2z2b", note("Plain.")),
          ];
    return Response.json({ records });
  };
  const shown = async (host: Parameters<typeof tabs>[0]) => {
    const read = await tabs(host).read(GROUP, { tab: "public" });
    return read.ok ? read.value.map((card) => card.kind === "text" && card.text) : read.failure;
  };

  test.each(["only-me", "followers", "a-level-of-tomorrow", 7])(
    "a card another app marked %p is not shown, and a page marked so shows none",
    async (visibility) => {
      expect(await shown(written({}, { visibility }))).toEqual(["Plain."]);
      expect(await shown(written({ visibility }, {}))).toEqual([]);
    },
  );

  test("a card and a page marked public are shown", async () => {
    expect(await shown(written({ visibility: "public" }, { visibility: "public" }))).toEqual(["Marked.", "Plain."]);
  });
});
