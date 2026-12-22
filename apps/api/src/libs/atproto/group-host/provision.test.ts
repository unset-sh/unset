import { describe, expect, test } from "bun:test";
import type { OAuthClient } from "@atproto/oauth-client";
import { Secret } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../../../domains/identity/index.ts";
import { NetGuardError } from "../../egress/index.ts";
import type { PdsResult } from "../pds/pds-call.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { loadServiceIdentity } from "../service-identity.ts";
import { createGroupFounding, retryingNonce } from "./provision.ts";

const MEMBER = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const HOST = "did:web:groups.unset.test";
const loaded = await loadServiceIdentity("https://unset.test", new Secret("1f".repeat(32)));
if (loaded === undefined) throw new Error("no identity");
const identity = loaded;
const client = { keyset: { list: () => [{ kid: "client" }] } } as unknown as OAuthClient;
const decode = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as unknown;

function founding(
  pds: PdsResult<string>,
  host: (path: string, init?: RequestInit) => Response,
  withClient: OAuthClient = client,
) {
  const asked: { path: string; auth?: string | null; body?: unknown }[] = [];
  const logged: [string, unknown][] = [];
  const pdsCall = (async () => pds) as PdsCall;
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
      throw new Error("nothing is founded here");
    },
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      asked.push({ path: url.pathname, auth: new Headers(init?.headers).get("authorization"), body });
      return host(url.pathname, init);
    },
  });
  return { found, asked, logged };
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

  test("an unexpected failure while provisioning is no outage, and says where it failed", async () => {
    const broken = {
      ...client,
      oauthResolver: {
        getAuthorizationServerMetadata: async () => {
          throw new SyntaxError("not the metadata expected");
        },
      },
    } as unknown as OAuthClient;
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
      const down = {
        ...client,
        oauthResolver: {
          getAuthorizationServerMetadata: async () => {
            throw new Error("Failed to resolve", { cause: new NetGuardError(code) });
          },
        },
      } as unknown as OAuthClient;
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
    const broken = {
      ...client,
      oauthResolver: {
        getAuthorizationServerMetadata: async () => {
          throw new SyntaxError("not the metadata expected");
        },
      },
    } as unknown as OAuthClient;
    const { found, asked } = founding(
      { kind: "ok", value: "service-auth" },
      (path) => describeServer(path) ?? Response.json({}),
      broken,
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
    const broken = {
      ...client,
      oauthResolver: {
        getAuthorizationServerMetadata: async () => {
          throw new SyntaxError("not the metadata expected");
        },
      },
    } as unknown as OAuthClient;
    const { found, asked, logged } = founding(
      { kind: "ok", value: "service-auth" },
      (path) =>
        path === "/xrpc/org.atgrp.internal.removeFounder"
          ? Response.json({ error: "Forbidden" }, { status: 403 })
          : (describeServer(path) ?? Response.json({})),
      broken,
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
