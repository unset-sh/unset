import { describe, expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { testClient } from "../libs/atproto/group-host/test-members.ts";
import { didDocument, identityOver, plcAnswering } from "../libs/atproto/identity.fake.ts";
import type { NetGuard } from "../libs/egress/index.ts";
import type { Did } from "../shared/identity/index.ts";
import type { Logger } from "../shared/log/index.ts";
import { wireCommunities } from "./communities.ts";

const ME = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const GROUP = "did:plc:cccccccccccccccccccccccc" as Did;
const HOST = "https://groups.example.com";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

const SERVER = `did:web:${new URL(HOST).hostname}`;

/** What was asked, as "caller method": the caller the token is from, when it is for this host and that one method. */
const asked = new Set<string>();
const done: string[] = [];

const METADATA = "/.well-known/oauth-authorization-server";
const ANSWERS: Readonly<Record<string, object>> = {
  "com.atproto.server.describeServer": { did: SERVER, availableUserDomains: [".c.example.com"] },
  "org.atgrp.internal.getGroup": {
    group: { did: GROUP, displayName: "Riders", avatar: CID, joinPolicy: "open" },
    viewer: { member: true, roles: [{ role: "admin" }], actions: [] },
  },
  "org.atgrp.leaveGroup": {},
  [METADATA]: {
    issuer: HOST,
    authorization_endpoint: `${HOST}/oauth/authorize`,
    token_endpoint: `${HOST}/oauth/token`,
    pushed_authorization_request_endpoint: `${HOST}/oauth/par`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: ["ES256"],
    scopes_supported: ["atproto"],
    authorization_response_iss_parameter_supported: true,
    require_pushed_authorization_requests: true,
    dpop_signing_alg_values_supported: ["ES256"],
    client_id_metadata_document_supported: true,
  },
};

/** The community host, which refuses what ANSWERS does not have. */
function host(to: string, headers: RequestInit["headers"]) {
  const { origin, pathname } = new URL(to);
  const method = pathname.replace("/xrpc/", "");
  const token = new Headers(headers).get("authorization");
  const [, caller, audience, asks] = /^Bearer (\w+) (\S+) (\S+)$/.exec(token ?? "") ?? [];
  const known = origin === HOST && (token === null || (audience === SERVER && asks === method));
  // unset's own OAuth client looks the host up before it acts as a group.
  if (method !== METADATA)
    asked.add(known ? `${caller ?? "anyone"} ${method.split(".").at(-1)}` : `${to} with ${token}`);
  const answer = ANSWERS[method];
  return Response.json(answer ?? { error: "NotAuthorized", message: "no" }, {
    status: answer === undefined ? 403 : 200,
  });
}

/** The communities as main.ts wires them, with a host at `url`, or none; everything it asks goes through one guard. */
async function wired(url: string | undefined, identified: boolean) {
  asked.clear();
  done.length = 0;
  const guard = {
    request: async (_policy: unknown, { url: to, headers }: { url: string; headers: RequestInit["headers"] }) => {
      const answer = host(to, headers);
      return { status: answer.status, headers: answer.headers, body: await answer.bytes() };
    },
  } as unknown as NetGuard;
  const getServiceAuth = async ({ aud, lxm }: { aud: string; lxm: string }) => ({
    data: { token: `member ${aud} ${lxm}` },
  });
  const stores = {
    config: { GROUP_HOST_URL: url },
    log: silent,
    client: await testClient(async (input) => host(input instanceof Request ? input.url : String(input), {}), silent),
    guard,
    pdsCall: async (_context: unknown, _did: Did, op: (agent: unknown) => Promise<unknown>) => ({
      kind: "ok",
      value: await op({ com: { atproto: { server: { getServiceAuth } } } }),
    }),
    serviceIdentity: !identified
      ? undefined
      : {
          did: "did:web:unset.example.com",
          signServiceJwt: async ({ aud, lxm }: { aud: string; lxm: string }) => `unset ${aud} ${lxm}`,
        },
    identity: identityOver({
      fetch: plcAnswering((did) => didDocument(did, HOST, [`${did.slice(8, 12)}.example.com`])),
      txt: async (record) => [`did=did:plc:${(record.split(".")[1]?.[0] ?? "").repeat(24)}`],
    }),
    groupGrants: { newest: async () => [GROUP], holdersOf: async () => [] },
    groupGrantEnds: {
      leaving: async () => undefined,
      retireOne: async (member: Did, group: Did) => void done.push(`grant of ${member} on ${group} ended`),
    },
    memberUser: async (did: Did) => `user of ${did}`,
    notificationStore: { insertUnder: async () => "stored" },
    pool: { options: {} },
  };
  const { routes, ...rest } = wireCommunities(
    stores as never,
    {
      pictureCheck: async () => "clear",
      verdicts: undefined,
      screenedAvatar: async () => ({ ok: false, reason: "not_found" }),
    } as never,
    {
      notificationSettings: {
        wants: async () => true,
        forget: async ({ did }: { did: Did }, source: string) => {
          done.push(`settings of ${did} for ${source} forgotten`);
          return { ok: true };
        },
      },
    } as never,
  );
  const app = internalApi(
    testDeps({
      ...routes,
      inactiveAmong: async () => new Set(),
      tabLease: { run: (_tab, save) => save(), guard: (repo) => repo },
      sessions: { current: async () => ({ did: ME, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      trust: { allow: async () => "allowed" } as never,
      members: { has: async () => false, standing: async () => "unknown" } as never,
      images: { draft: async () => ({ webp: new Uint8Array([1]) }) } as never,
    }),
  );
  return { ...rest, routes, app };
}

const DRAFT = "3f2b8a44-6c1d-4c37-9d53-0d0f6a3f9f10";
const EDIT = { documents: [{ rkey: "3jzfcijpj2z2i", cid: CID, delete: true }] };
const AT = `/communities/${GROUP}`;
/** Each route: its status without a host, then with one, and what it asks that host. */
const ROUTES: readonly (readonly [route: string, off: number, on: number, asks: readonly string[], body?: object])[] = [
  ["GET /communities/handle-domain", 503, 200, ["anyone describeServer"]],
  ["GET /communities", 503, 200, ["unset getGroup"]],
  [`GET ${AT}`, 503, 200, ["unset getGroup"]],
  [
    "POST /communities",
    503,
    403,
    ["anyone describeServer", "member redeemAdmission"],
    { name: "riders", displayName: "Riders" },
  ],
  [`PATCH ${AT}`, 503, 403, ["member getGroupAuth", "unset getGroup"], { joinPolicy: "open" }],
  [`GET ${AT}/avatar`, 503, 403, ["member listSpaceRecords", "unset getGroup"]],
  [`PUT ${AT}/avatar`, 503, 403, ["member getGroupAuth", "unset getGroup"], { draft: DRAFT, cid: CID }],
  [`DELETE ${AT}/avatar?cid=${CID}`, 503, 403, ["member getGroupAuth", "unset getGroup"]],
  [`GET ${AT}/join-form`, 503, 502, ["unset getGroup", "unset listSpaceRecords"]],
  [
    `PUT ${AT}/join-form`,
    503,
    403,
    ["member getGroupAuth", "unset getGroup", "unset listSpaceRecords"],
    { rules: [], questions: [] },
  ],
  ["GET /me/communities", 503, 403, ["member getActorGroups"]],
  [`GET /me${AT}`, 503, 502, ["member getGroup", "unset getGroup"]],
  [`PUT /me${AT}`, 503, 502, ["member getGroup", "unset getGroup"]],
  [`DELETE /me${AT}`, 503, 204, ["member leaveGroup", "unset getGroup"]],
  [`PUT ${AT}/members/${OTHER}`, 503, 403, ["member getGroupAuth", "unset getGroup"]],
  [`DELETE ${AT}/requests/${OTHER}`, 503, 403, ["member denyJoinRequest", "unset getGroup"]],
  [`GET ${AT}/activity`, 503, 403, ["member getGroup", "member listSpaceRecords", "unset getGroup"]],
  [`GET ${AT}/members`, 503, 403, ["member listMembers", "unset getGroup"]],
  [`GET ${AT}/tabs/public`, 503, 502, ["unset getGroup", "unset listSpaceRecords"]],
  [`GET ${AT}/tabs/members`, 503, 403, ["member listSpaceRecords", "unset getGroup"]],
  ...["documents", "pictures"].map(
    (kind) =>
      [
        `GET ${AT}/tabs/public/${kind}`,
        503,
        403,
        ["member getGroupAuth", "member listSpaceRecords", "unset getGroup"],
      ] as const,
  ),
  [
    `PATCH ${AT}/tabs/public/documents`,
    503,
    403,
    ["member getGroupAuth", "member listSpaceRecords", "unset getGroup"],
    EDIT,
  ],
  [
    `GET /users/${GROUP}/images/3jzfcijpj2z2i/${CID}`,
    404,
    404,
    ["member getGroupAuth", "member listSpaceRecords", "unset listSpaceRecords"],
  ],
  [`GET /users/${GROUP}/avatar`, 404, 404, ["unset getGroup", "unset getSpaceBlob"]],
];

const send = (app: ReturnType<typeof internalApi>, route: string, body?: object) => {
  const [method = "", path = ""] = route.split(" ");
  const json = body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } };
  return app.handle(new Request(`http://backend${path}`, { method, ...json }));
};

test.each([
  ["no community host", undefined, true],
  ["a host whose address can carry no did:web", `${HOST}:8443`, true],
  ["a host, but no identity of unset's own to ask it with", HOST, false],
] as const)("with %s every route says communities are off, and asks nobody", async (_name, url, identified) => {
  const { app, communityMembership, groupFounders } = await wired(url, identified);
  for (const [route, off, , , body] of ROUTES) {
    const response = await send(app, route, body);
    const { code } = (await response.json()) as { code: string };
    expect([route, response.status, code]).toEqual([route, off, off === 404 ? "not_found" : "communities_unavailable"]);
  }
  expect([...asked]).toEqual([]);
  // What the settings page and the jobs leave out.
  expect([communityMembership, groupFounders]).toEqual([undefined, undefined]);
});

describe("with a community host", () => {
  test.each(ROUTES.map((row) => [row[0], row] as const))(
    "%s asks it, each call for that host and method alone",
    async (route, [, , on, asks, body]) => {
      const { app } = await wired(HOST, true);
      expect((await send(app, route, body)).status).toBe(on);
      expect([...asked].sort()).toEqual([...asks]);
    },
  );

  test("leaving ends unset's grant there and forgets the settings for it", async () => {
    const { app } = await wired(HOST, true);
    await send(app, `DELETE /me${AT}`);
    expect(done).toEqual([`grant of ${ME} on ${GROUP} ended`, `settings of ${ME} for community:${GROUP} forgotten`]);
  });

  test("the founders' clean-up asks it in unset's name", async () => {
    const { groupFounders } = await wired(HOST, true);
    await groupFounders?.admits(ME).catch(() => undefined);
    expect([...asked]).toEqual(["unset listFounders"]);
  });
});
