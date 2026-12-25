import { describe, expect, test } from "bun:test";
import type { OAuthClient } from "@atproto/oauth-client";
import { Secret } from "@unset-sh/server-kit";
import type { Logger } from "../../../shared/log/index.ts";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { NetGuardError } from "../../egress/index.ts";
import type { PdsResult } from "../pds/pds-call.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { PDS, standInServer } from "../oauth/test-oauth-server.ts";
import { loadServiceIdentity } from "../service-identity.ts";
import { createGroupFounding, retryingNonce } from "./provision.ts";
import { testClient } from "./test-members.ts";

const MEMBER = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const HOST = "did:web:groups.unset.test";
const loaded = await loadServiceIdentity("https://unset.test", new Secret("1f".repeat(32)));
if (loaded === undefined) throw new Error("no identity");
const identity = loaded;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const LIST = "/xrpc/org.atgrp.internal.listFounders";
/** The host's list with the member on it, let in by `admittedBy`, or by an invite code. */
const founderBy = (admittedBy?: string) =>
  Response.json({
    founders: [
      { did: MEMBER, admittedAt: "2026-12-23T12:00:00.000Z", ...(admittedBy === undefined ? {} : { admittedBy }) },
    ],
  });
/** The host as an authorization server, and the group's document naming it. */
const authorizationServer = standInServer();
const client = await testClient(
  async (input, init) => {
    const own = await (await authorizationServer.answer(new Request(input as Request, init))).text();
    return new Response(own.replaceAll(PDS, "https://groups.unset.test"), {
      headers: { "content-type": "application/json" },
    });
  },
  quiet,
  identityOver(
    { fetch: plcAnswering((did) => (did === GROUP ? didDocument(did, "https://groups.unset.test") : undefined)) },
    { internalHosts: ["groups.unset.test"] },
  ).oauth,
);
/** The client while the host's metadata cannot be read, for `error`. */
const withoutMetadata = (error: Error) =>
  Object.create(client, {
    oauthResolver: {
      value: {
        getAuthorizationServerMetadata: async () => {
          throw error;
        },
      },
    },
  }) as OAuthClient;
const decode = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as unknown;

function founding(
  pds: PdsResult<string>,
  host: (path: string, init?: RequestInit) => Response,
  withClient: OAuthClient = client,
  founders?: "by host",
) {
  const asked: { path: string; auth?: string | null; body?: unknown }[] = [];
  const logged: [string, unknown][] = [];
  const ended: string[] = [];
  const calls: { ctx: Parameters<PdsCall>[0]; opts: Parameters<PdsCall>[3]; at: number }[] = [];
  const pdsCall = (async (ctx, _did, _op, opts) => {
    calls.push({ ctx, opts, at: performance.now() });
    return pds;
  }) as PdsCall;
  const found = createGroupFounding({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    identity,
    client: withClient,
    pdsCall,
    log: {
      info: () => undefined,
      warn: (event, fields) => logged.push([event, fields]),
      error: (event, fields) => logged.push([event, fields]),
      logError: () => undefined,
    },
    scope: "atproto",
    saveGrant: async () => {
      throw new Error("the grant is not saved");
    },
    endGrant: async ({ tokenSet }) => void ended.push(tokenSet.refresh_token ?? ""),
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      asked.push({ path: url.pathname, auth: new Headers(init?.headers).get("authorization"), body });
      const answer = host(url.pathname, init);
      // Unless a test says otherwise, unset's own admission made the member a founder.
      return url.pathname === LIST && founders === undefined ? founderBy("did:web:unset.test") : answer;
    },
  });
  return { found, asked, logged, ended, calls };
}

const describeServer = (path: string) =>
  path === "/xrpc/com.atproto.server.describeServer"
    ? Response.json({ availableUserDomains: [".c.unset.test"], did: HOST })
    : undefined;

describe("founding a community on the group host", () => {
  test("a name that is no DNS label asks nothing", async () => {
    const { found, asked } = founding({ kind: "ok", value: "service-auth" }, () => new Response(null, { status: 500 }));
    expect(await found(MEMBER, { name: "Rid.ers", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "invalid",
    });
    expect(asked).toEqual([]);
  });

  test("a grant without the founding scope stops before the host hears of the member", async () => {
    const { found, asked } = founding(
      { kind: "scope_missing" },
      (path) => describeServer(path) ?? new Response(null, { status: 500 }),
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "scope_missing",
    });
    expect(asked.map((call) => call.path)).toEqual(["/xrpc/com.atproto.server.describeServer"]);
  });

  test("unset's admission names the member, for this host and redeemAdmission, sent with the member's service auth", async () => {
    const { found, asked } = founding(
      { kind: "ok", value: "member-service-auth" },
      (path) => describeServer(path) ?? Response.json({ error: "InvalidAdmission" }, { status: 400 }),
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "not_allowed",
    });
    const redeem = asked.find((call) => call.path === "/xrpc/org.atgrp.internal.redeemAdmission");
    if (redeem === undefined) throw new Error("no admission was redeemed");
    expect(redeem.auth).toBe("Bearer member-service-auth");
    const { token } = redeem.body as { token: string };
    expect(decode(token)).toMatchObject({
      iss: "did:web:unset.test",
      aud: HOST,
      lxm: "org.atgrp.internal.redeemAdmission",
      sub: MEMBER,
    });
  });

  test("the member's service auth is asked for once, with ten seconds for it", async () => {
    const { found, calls } = founding({ kind: "scope_missing" }, (path) => describeServer(path) ?? new Response());
    await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" });
    expect(calls.map(({ opts }) => opts)).toEqual([{ idempotent: true }]);
    const [call] = calls;
    expect(call?.ctx?.memo).toEqual(new Map());
    expect(call?.ctx?.deadline.aborted).toBe(false);
    expect((call?.ctx?.deadlineAt ?? 0) - (call?.at ?? 0)).toBeWithin(9_000, 10_001);
  });

  test("an unexpected failure while provisioning is no outage, and says where it failed", async () => {
    const broken = withoutMetadata(new SyntaxError("not the metadata expected"));
    const { found, logged } = founding(
      { kind: "ok", value: "service-auth" },
      (path) => describeServer(path) ?? Response.json({ issuer: HOST }),
      broken,
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "failed",
    });
    expect(logged).toEqual([["community.found_failed", { phase: "provision", kind: "SyntaxError" }]]);
  });

  test("a host that cannot be reached while provisioning is an outage, a request the guard refuses is not", async () => {
    for (const [code, failure] of [
      ["egress.timeout", "host_unreachable"],
      ["egress.connect", "host_unreachable"],
      ["egress.private_address", "failed"],
    ] as const) {
      const down = withoutMetadata(new Error("Failed to resolve", { cause: new NetGuardError(code) }));
      const { found } = founding(
        { kind: "ok", value: "service-auth" },
        (path) => describeServer(path) ?? Response.json({}),
        down,
      );
      const asked = await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" });
      expect(asked, code).toEqual({ ok: false, failure });
    }
  });

  test("the founder status the admission gave ends whatever provisioning did, by unset's own service auth", async () => {
    const { found, asked } = founding(
      { kind: "ok", value: "service-auth" },
      (path) => describeServer(path) ?? Response.json({}),
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "failed",
    });
    const removal = asked.find((call) => call.path === "/xrpc/org.atgrp.internal.removeFounder");
    if (removal === undefined) throw new Error("the founder status was kept");
    expect(removal.body).toEqual({ did: MEMBER });
    expect(decode((removal.auth ?? "").replace(/^Bearer /, ""))).toMatchObject({
      iss: "did:web:unset.test",
      aud: HOST,
      lxm: "org.atgrp.internal.removeFounder",
    });
  });

  test("a host that keeps the founder is logged and changes no outcome; a refused admission needs no removal", async () => {
    const { found, asked, logged } = founding({ kind: "ok", value: "service-auth" }, (path) =>
      path === "/xrpc/org.atgrp.internal.removeFounder"
        ? Response.json({ error: "Forbidden" }, { status: 403 })
        : (describeServer(path) ?? Response.json({})),
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "failed",
    });
    expect(asked.filter((call) => call.path === "/xrpc/org.atgrp.internal.removeFounder")).toHaveLength(1);
    expect(logged).toContainEqual(["community.founder_kept", { status: 403 }]);
    const refused = founding(
      { kind: "ok", value: "service-auth" },
      (path) => describeServer(path) ?? Response.json({ error: "InvalidAdmission" }, { status: 400 }),
    );
    await refused.found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" });
    expect(refused.asked.map((call) => call.path)).not.toContain("/xrpc/org.atgrp.internal.removeFounder");
  });

  test("the founder status ends also when the answer to the admission is lost", async () => {
    const lost = [
      () => {
        throw new TypeError("connection closed");
      },
      () => new Response(null, { status: 502 }),
    ];
    for (const answer of lost) {
      const { found, asked } = founding({ kind: "ok", value: "service-auth" }, (path) =>
        path.endsWith("redeemAdmission") ? answer() : (describeServer(path) ?? Response.json({})),
      );
      expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
        ok: false,
        failure: "host_unreachable",
      });
      const removal = asked.find((call) => call.path === "/xrpc/org.atgrp.internal.removeFounder");
      expect(removal?.body).toEqual({ did: MEMBER });
    }
  });

  test("a member the host's operator or an invite code let in stays a founder, however the admission was answered", async () => {
    for (const admittedBy of ["did:web:operator.test", undefined])
      for (const redeemed of [200, 502]) {
        const { found, asked, logged } = founding(
          { kind: "ok", value: "service-auth" },
          (path) => {
            if (path === LIST) return founderBy(admittedBy);
            if (path.endsWith("redeemAdmission")) return Response.json({}, { status: redeemed });
            return describeServer(path) ?? Response.json({});
          },
          client,
          "by host",
        );
        await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" });
        expect(asked.map(({ path }) => path)).toContain(LIST);
        expect(asked.map(({ path }) => path)).not.toContain("/xrpc/org.atgrp.internal.removeFounder");
        expect(logged.map(([event]) => event)).not.toContain("community.founder_kept");
      }
  });

  test("a founder is left to the later pass while the host does not say who let them in", async () => {
    const { found, asked, logged } = founding(
      { kind: "ok", value: "service-auth" },
      (path) => (path === LIST ? new Response(null, { status: 502 }) : (describeServer(path) ?? Response.json({}))),
      client,
      "by host",
    );
    await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" });
    expect(asked.map(({ path }) => path)).not.toContain("/xrpc/org.atgrp.internal.removeFounder");
    expect(logged).toContainEqual(["community.founder_kept", { kind: "Error" }]);
  });

  test("what founding needs from the host's metadata is asked for before the admission is redeemed", async () => {
    const down = withoutMetadata(new SyntaxError("not the metadata expected"));
    const { found, asked } = founding(
      { kind: "ok", value: "service-auth" },
      (path) => describeServer(path) ?? Response.json({}),
      down,
    );
    await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" });
    expect(asked.map(({ path }) => path)).not.toContain("/xrpc/org.atgrp.internal.redeemAdmission");
  });

  test("a grant that cannot be saved is ended, and the member told that the community exists", async () => {
    const { found, ended, asked } = founding({ kind: "ok", value: "service-auth" }, (path) =>
      path.endsWith("provisionGroup")
        ? Response.json({
            session: {
              access_token: "at-new",
              refresh_token: "rt-new",
              token_type: "DPoP",
              sub: GROUP,
              expires_in: 3600,
              scope: "atproto",
            },
          })
        : (describeServer(path) ?? Response.json({})),
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "incomplete",
    });
    expect(ended).toEqual(["rt-new"]);
    expect(asked.at(-1)?.path).toBe("/xrpc/org.atgrp.internal.removeFounder");
  });

  test("a host that can't say its handle domain is unreachable", async () => {
    const { found } = founding({ kind: "ok", value: "service-auth" }, () => new Response(null, { status: 502 }));
    expect(await found(MEMBER, { name: "riders", displayName: "Riders", joinPolicy: "open" })).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
  });

  test("the host's resource-server nonce challenge is answered once with a fresh request", async () => {
    const sent: number[] = [];
    const challenge = { "www-authenticate": 'DPoP error="use_dpop_nonce"', "dpop-nonce": "nonce-1" };
    const nonce = new Response(null, { status: 401, headers: challenge });
    const answers = [nonce, Response.json({ error: "HandleTaken" }, { status: 400 })];
    const response = await retryingNonce(async () => {
      sent.push(sent.length);
      return answers[sent.length - 1] ?? new Response(null, { status: 500 });
    });
    expect(sent).toEqual([0, 1]);
    expect(response.status).toBe(400);
  });

  test.each([
    ["for another reason", 401, { "www-authenticate": 'DPoP error="invalid_token"', "dpop-nonce": "nonce-1" }],
    ["without a nonce", 401, { "www-authenticate": 'DPoP error="use_dpop_nonce"' }],
    ["under another status", 408, { "www-authenticate": 'DPoP error="use_dpop_nonce"', "dpop-nonce": "nonce-1" }],
  ])("a refusal %s is not sent again", async (_what, status, headers) => {
    let sent = 0;
    const response = await retryingNonce(async () => {
      sent += 1;
      return new Response(null, { status, headers });
    });
    expect(sent).toBe(1);
    expect(response.status).toBe(status);
  });
});
