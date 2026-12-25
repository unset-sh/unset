// What each standing in a community reads over HTTP, through the real group-host clients. The host alone decides who is
// in and what their roles allow, so it stands in here with that decision written out for each standing: a role tab is
// asked for as the caller, and the host's refusal, or its silence, never becomes a grant.
import { describe, expect, test } from "bun:test";
import { TAB_NAMES, type TabName } from "../modules/communities/tabs.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { CARD_COLLECTION } from "../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import { createGroupMembership, MEMBER_METHODS } from "../libs/atproto/group-host/membership.ts";
import { createCommunityTabs, tabSpace } from "../libs/atproto/group-host/tabs.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import type { ServiceIdentity } from "../libs/atproto/service-identity.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "./test-deps/index.ts";

const HOST = { url: new URL("https://groups.unset.test"), did: "did:web:groups.unset.test" };
const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";

type Case = {
  readonly who: string;
  readonly signedIn: boolean;
  /** How the host sees the caller: its `viewer`, or that it does not answer. */
  readonly viewer: Readonly<Record<string, unknown>> | "down";
  /** The role tabs the host's policy lets the caller read. */
  readonly admits: readonly TabName[];
  /** What the caller's standing answers: the tabs it offers, or the refusal. */
  readonly standing: readonly TabName[] | string;
  /** For each tab, `read` or the refusal. */
  readonly tabs: Readonly<Record<TabName, string>>;
};

/** The host's viewerState: membership, roles and actions are in every answer, also about someone with no part in it. */
const seen = (member: boolean, roles: readonly string[] = [], more: object = {}) => ({
  member,
  roles: roles.map((role) => ({ role })),
  actions: [],
  ...more,
});

const CASES: readonly Case[] = [
  {
    who: "a visitor",
    signedIn: false,
    viewer: seen(false),
    admits: [],
    standing: "401 no_session",
    tabs: { public: "read", members: "401 no_session", admins: "401 no_session" },
  },
  {
    who: "someone never in it",
    signedIn: true,
    viewer: seen(false),
    admits: [],
    standing: ["public"],
    tabs: { public: "read", members: "403 forbidden", admins: "403 forbidden" },
  },
  {
    who: "someone waiting to be let in",
    signedIn: true,
    viewer: seen(false, [], { request: {} }),
    admits: [],
    standing: ["public"],
    tabs: { public: "read", members: "403 forbidden", admins: "403 forbidden" },
  },
  {
    who: "a member",
    signedIn: true,
    viewer: seen(true, ["member"]),
    admits: ["members"],
    standing: ["public", "members"],
    tabs: { public: "read", members: "read", admins: "403 forbidden" },
  },
  {
    who: "an admin",
    signedIn: true,
    viewer: seen(true, ["member", "admin"]),
    admits: ["members", "admins"],
    standing: ["public", "members", "admins"],
    tabs: { public: "read", members: "read", admins: "read" },
  },
  {
    who: "a former admin, now a member",
    signedIn: true,
    viewer: seen(true, ["member"]),
    admits: ["members"],
    standing: ["public", "members"],
    tabs: { public: "read", members: "read", admins: "403 forbidden" },
  },
  {
    who: "a former admin who left, with the role still listed",
    signedIn: true,
    viewer: seen(false, ["member", "admin"]),
    admits: [],
    standing: ["public"],
    tabs: { public: "read", members: "403 forbidden", admins: "403 forbidden" },
  },
  {
    who: "an admin whose host is down",
    signedIn: true,
    viewer: "down",
    admits: [],
    standing: "503 host_unreachable",
    tabs: { public: "503 host_unreachable", members: "503 host_unreachable", admins: "503 host_unreachable" },
  },
];

function app({ signedIn, viewer, admits }: Case) {
  const pdsCall = (async (_ctx, did, op) => {
    expect(did).toBe(ME);
    const getServiceAuth = async () => ({ data: { token: "as-the-caller" } });
    return {
      kind: "ok",
      value: await op({ com: { atproto: { server: { getServiceAuth } } } } as never, undefined as never),
    };
  }) as PdsCall;
  const host = async (input: string | URL | Request, init?: RequestInit) => {
    if (viewer === "down") return new Response(null, { status: 502 });
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith(MEMBER_METHODS.group)) return Response.json({ group: { did: GROUP, viewer } });
    const tab = TAB_NAMES.find((name) => tabSpace(GROUP, name) === url.searchParams.get("space"));
    if (tab === undefined) throw new Error("the host was asked for something else");
    const caller = new Headers(init?.headers).get("authorization") === "Bearer as-the-caller";
    if (tab !== "public" && !(caller && admits.includes(tab)))
      return Response.json({ error: "NotAuthorized" }, { status: 403 });
    const collection = url.searchParams.get("collection") ?? url.searchParams.get("uri")?.split("/").at(-2) ?? "";
    const card = `${CARD_COLLECTION}/3jzfcijpj2z2a`;
    const record =
      collection === PAGE_COLLECTION
        ? { path: `${PAGE_COLLECTION}/self`, value: { cards: [{ uri: `at://${GROUP}/${card}` }] } }
        : { path: card, value: { content: { $type: "sh.unset.md.defs#document", text: tab } } };
    const value = { $type: collection, ...record.value };
    return Response.json({
      records: [{ uri: `${tabSpace(GROUP, tab)}/${GROUP}/${record.path}`, repo: GROUP, cid: CID, value }],
    });
  };
  const options = { ...HOST, pdsCall, fetch: host };
  return internalApi(
    testDeps({
      sessions: { current: async () => (signedIn ? { did: ME, expiresAt: new Date() } : null) },
      authorizer: { may: async () => "allow" },
      communities: async () => ({ ok: true, community: { did: GROUP, handle: "riders.c.unset.test" } }),
      membership: createGroupMembership({
        ...options,
        hosted: async () => ({ ok: true, handle: "riders.c.unset.test" }),
        asGroup: async () => ({ ok: false, failure: "forbidden" }),
        stillHeld: async () => true,
      }),
      tabs: createCommunityTabs({
        ...options,
        identity: { signServiceJwt: async () => "as-unset" } as unknown as ServiceIdentity,
      }),
    }),
  );
}

describe.each(CASES)("$who", (each) => {
  const get = async (path: string) => {
    const response = await app(each).handle(new Request(`http://backend${path}`));
    const body = (await response.json()) as { code?: string; tabs?: string[]; cards?: { text: string }[] };
    return response.status === 200 ? body : `${response.status} ${body.code}`;
  };

  test("is offered only the tabs their standing reads now", async () => {
    const answer = await get("/me/communities/riders.c.unset.test");
    expect(typeof answer === "string" ? answer : answer.tabs).toEqual(each.standing as string[]);
  });

  test.each(TAB_NAMES)("asking for the %s tab gets what the host allows", async (tab) => {
    const answer = await get(`/communities/riders.c.unset.test/tabs/${tab}`);
    const read = typeof answer !== "string" && answer.cards?.[0]?.text === tab ? "read" : answer;
    expect(read).toEqual(each.tabs[tab]);
  });
});
