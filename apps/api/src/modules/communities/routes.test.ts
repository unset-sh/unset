// The community routes through the internal API, over the real operations (domains/community/community.ts) and an
// in-memory host: founding, who sees the member list, and how each refusal answers.
import { describe, expect, test } from "bun:test";
import type { Decision } from "../../domains/authz/index.ts";
import { type CommunityHost, createCommunities, type Member } from "../../domains/community/community.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps } from "../../server/test-deps.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const OTHER = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const COMMUNITY = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

function app(members: Member[] | null, decision: Decision = "allow", configured = true) {
  let list = members;
  const host: CommunityHost = {
    found: async () => ({ ok: true, did: COMMUNITY }),
    holds: async (did) => did === COMMUNITY,
    members: async () => list,
    publicPages: async () => [{ rkey: "self", cid: "bafyreiversion1", value: { cards: [] } }],
    putPage: async (_, __, ___, ____, base) =>
      base === "bafyreistale" ? { ok: false, reason: "conflict" } : { ok: true, cid: "bafyreinewversion" },
    setMember: async (_, did, role) => {
      list = (list ?? []).filter((member) => member.did !== did);
      if (role !== null) list.push({ did, role });
      return true;
    },
  };
  const authorizer = { may: async () => decision, ready: async () => true };
  const communities = createCommunities({
    host,
    authorizer,
    facts: { recordRole: async () => undefined, forgetRole: async () => undefined },
    serialise: (_, fn) => fn(),
    memberPages: async (viewer) => (viewer === OTHER ? "forbidden" : []),
    handleDomain: ".staging.unset.name",
  });
  return internalApi(
    testDeps({
      sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
      authorizer,
      communities: configured ? communities : undefined,
    }),
  );
}

const call = (api: ReturnType<typeof app>, method: string, path: string, body?: unknown) =>
  api.handle(
    new Request(`http://backend${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    }),
  );
const codeOf = async (response: Response) => ((await response.json()) as { code: string }).code;

describe("POST /communities", () => {
  test("founds one under the community domain", async () => {
    const response = await call(app([]), "POST", "/communities", { name: "Hikers", handle: "hikers" });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ did: COMMUNITY, handle: "hikers.staging.unset.name" });
  });

  test("a bad handle is 400, and no community PDS is 503", async () => {
    expect(await codeOf(await call(app([]), "POST", "/communities", { name: "x", handle: "Bad_" }))).toBe(
      "handle_invalid",
    );
    const none = await call(app([], "allow", false), "POST", "/communities", { name: "x", handle: "hikers" });
    expect([none.status, await codeOf(none)]).toEqual([503, "communities_unavailable"]);
  });
});

describe("members", () => {
  const seeded: Member[] = [
    { did: ME, role: "owner" },
    { did: OTHER, role: "member" },
  ];

  test("a member reads the list; someone the copy refuses gets 403", async () => {
    const read = await call(app([...seeded]), "GET", `/communities/${COMMUNITY}/members`);
    expect(await read.json()).toEqual({ data: seeded });
    const refused = await call(app([...seeded], "deny"), "GET", `/communities/${COMMUNITY}/members`);
    expect([refused.status, await codeOf(refused)]).toEqual([403, "forbidden"]);
    const down = await call(app([...seeded], "unavailable"), "GET", `/communities/${COMMUNITY}/members`);
    expect(down.status).toBe(503);
  });

  test("the owner makes an admin, and cannot leave", async () => {
    const api = app([...seeded]);
    expect((await call(api, "PUT", `/communities/${COMMUNITY}/members/${OTHER}`, { role: "admin" })).status).toBe(204);
    const leave = await call(api, "DELETE", `/communities/${COMMUNITY}/members/${ME}`);
    expect([leave.status, await codeOf(leave)]).toEqual([403, "owner_transfer"]);
  });

  test("ownership is not a role the route gives", async () => {
    const response = await call(app([...seeded]), "PUT", `/communities/${COMMUNITY}/members/${OTHER}`, {
      role: "owner",
    });
    expect(response.status).toBe(422);
  });
});

describe("pages", () => {
  const seeded: Member[] = [{ did: ME, role: "owner" }];

  test("anyone reads the public pages; a member the host admits reads the members' too", async () => {
    const read = await call(app([...seeded]), "GET", `/communities/${COMMUNITY}/pages`);
    expect(await read.json()).toEqual({
      public: [{ rkey: "self", cid: "bafyreiversion1", value: { cards: [] } }],
      members: [],
    });
  });

  test("an owner's save over a stale version is 409", async () => {
    const api = app([...seeded]);
    const path = `/communities/${COMMUNITY}/pages/members/events`;
    expect(await (await call(api, "PUT", path, { base: null, title: "Events", cards: [] })).json()).toEqual({
      cid: "bafyreinewversion",
    });
    const stale = await call(api, "PUT", path, { base: "bafyreistale", cards: [] });
    expect([stale.status, await codeOf(stale)]).toEqual([409, "conflict"]);
  });
});

test("GET /communities/:community counts members for anyone, and 404s another account", async () => {
  const api = app([{ did: ME, role: "owner" }]);
  expect(await (await call(api, "GET", `/communities/${COMMUNITY}`)).json()).toEqual({ members: 1 });
  expect((await call(api, "GET", `/communities/${OTHER}`)).status).toBe(404);
});
