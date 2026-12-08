import { describe, expect, test } from "bun:test";
import type { OAuthClient } from "@atproto/oauth-client";
import { Secret } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../../../domains/identity/index.ts";
import type { PdsResult } from "../pds/pds-call.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { loadServiceIdentity } from "../service-identity.ts";
import { createGroupFounding } from "./provision.ts";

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
    expect(await found(MEMBER, { name: "Rid.ers", displayName: "Riders" })).toEqual({ ok: false, failure: "invalid" });
    expect(asked).toEqual([]);
  });

  test("a grant without the founding scope stops before the host hears of the member", async () => {
    const { found, asked } = founding(
      { kind: "scope_missing" },
      (path) => describeServer(path) ?? new Response(null, { status: 500 }),
    );
    expect(await found(MEMBER, { name: "riders", displayName: "Riders" })).toEqual({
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
    expect(await found(MEMBER, { name: "riders", displayName: "Riders" })).toEqual({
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
    expect(await found(MEMBER, { name: "riders", displayName: "Riders" })).toEqual({ ok: false, failure: "failed" });
    expect(logged).toEqual([["community.found_failed", { phase: "provision", kind: "SyntaxError" }]]);
  });

  test("a host that can't say its handle domain is unreachable", async () => {
    const { found } = founding({ kind: "ok", value: "service-auth" }, () => new Response(null, { status: 502 }));
    expect(await found(MEMBER, { name: "riders", displayName: "Riders" })).toEqual({
      ok: false,
      failure: "host_unreachable",
    });
  });
});
