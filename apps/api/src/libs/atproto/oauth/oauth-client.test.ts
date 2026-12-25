// The loopback client's metadata, and construction of the library client over our stores,
// lock, fetch and identity resolver.
import { describe, expect, test } from "bun:test";
import { JoseKey } from "@atproto/jwk-jose";
import type { LogEvent, LogFields, Logger } from "../../../shared/log/index.ts";
import { BodyTooLargeError, ConfigError, Secret } from "@unset-sh/server-kit";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import {
  clientMetadata,
  createOAuthClient,
  runtimeImplementation,
  type SavedSession,
  type SavedState,
} from "./oauth-client.ts";
import { SCOPE } from "./scopes.ts";

const REDIRECT = "http://127.0.0.1:8080/auth/callback";

const memory = <V>() => {
  const map = new Map<string, V>();
  return {
    map,
    get: async (key: string) => map.get(key),
    set: async (key: string, value: V) => void map.set(key, value),
    del: async (key: string) => void map.delete(key),
  };
};

const silentLog: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  logError: () => undefined,
};

/** Client options with no network: every fetch answers 503 and no handle resolves. */
function baseOptions() {
  return {
    redirectUri: REDIRECT,
    stateStore: memory<SavedState>(),
    sessionStore: memory<SavedSession>(),
    requestLock: async <T>(_name: string, fn: () => T | PromiseLike<T>) => fn(),
    fetch: async () => new Response(null, { status: 503 }),
    identityResolver: identityOver({ fetch: async () => new Response(null, { status: 503 }) }).oauth,
    knownPds: () => undefined,
    log: silentLog,
  };
}

describe("client", () => {
  test("https_uses_confidential_auth_and_exposes_only_its_public_key", async () => {
    const key = await JoseKey.generate(["ES256"], "staging-test");
    const { client, metadata } = await createOAuthClient({
      ...baseOptions(),
      redirectUri: "https://unset.example/auth/callback",
      signingKeyset: new Secret(JSON.stringify({ keys: [key.privateJwk] })),
    });
    expect(client.clientMetadata).toMatchObject({
      client_id: "https://unset.example/oauth-client-metadata.json",
      client_name: "unset",
      client_uri: "https://unset.example",
      tos_uri: "https://unset.example/legal/terms",
      policy_uri: "https://unset.example/legal/privacy",
      redirect_uris: ["https://unset.example/auth/callback"],
      application_type: "web",
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
      dpop_bound_access_tokens: true,
      grant_types: ["authorization_code", "refresh_token"],
    });
    expect(metadata).toMatchObject({ client_name: "unset", tos_uri: "https://unset.example/legal/terms" });
    expect(metadata.jwks?.keys).toHaveLength(1);
    expect(metadata.jwks?.keys[0]).toMatchObject({ kid: "staging-test", kty: "EC", crv: "P-256" });
    expect(JSON.stringify(metadata)).not.toContain('"d"');
    // Report only a boolean if this fails; private test coordinates must never reach test output.
    expect(JSON.stringify(metadata).includes((key.privateJwk as Record<string, unknown>).d as string)).toBe(false);
    expect(metadata.jwks?.keys[0]?.x).toBe((key.publicJwk as Record<string, unknown>).x as string);
  });

  test("https_publishes_only_the_named_members_of_a_key_that_has_more", async () => {
    const { privateJwk } = await JoseKey.generate(["ES256"], "staging-test");
    const more = { key_ops: ["sign"], ext: true, iat: 1, x5t: "thumbprint", unknown: "kept nowhere" };
    const { client, metadata } = await createOAuthClient({
      ...baseOptions(),
      redirectUri: "https://unset.example/auth/callback",
      signingKeyset: new Secret(JSON.stringify({ keys: [{ ...privateJwk, ...more }] })),
    });
    expect(metadata.jwks?.keys.map((key) => Object.keys(key).sort())).toEqual([["alg", "crv", "kid", "kty", "x", "y"]]);
    // A boolean, as above.
    const secret = (privateJwk as Record<string, unknown>).d as string;
    expect(JSON.stringify([metadata, client.clientMetadata, client.jwks]).includes(secret)).toBe(false);
  });

  test("https_refuses_absent_invalid_public_only_or_duplicate_signing_keys_without_echoing_them", async () => {
    const key = await JoseKey.generate(["ES256"], "staging-test");
    const other = await JoseKey.generate(["ES256"], "other-test");
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      undefined,
      "not-json-private-marker",
      "{}",
      '{"keys":[]}',
      JSON.stringify({ keys: [key.publicJwk] }),
      JSON.stringify({ keys: [key.privateJwk, key.privateJwk] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, d: "invalid-private-marker" }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, kid: undefined }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, alg: "ES384" }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, key_ops: ["verify"] }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, key_ops: ["deriveBits"] }] }),
      // The private part of another key: it signs, but not what the published key verifies.
      JSON.stringify({ keys: [{ ...key.privateJwk, d: (other.privateJwk as Record<string, unknown>).d }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, nbf: now + 3600 }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, exp: now - 60 }] }),
      JSON.stringify({ keys: [{ ...key.privateJwk, revoked: { revoked_at: now - 60 } }] }),
    ];
    for (const value of bad) {
      const made = createOAuthClient({
        ...baseOptions(),
        redirectUri: "https://unset.example/auth/callback",
        ...(value === undefined ? {} : { signingKeyset: new Secret(value) }),
      });
      await expect(made).rejects.toBeInstanceOf(ConfigError);
      await expect(made).rejects.toThrow("ATPROTO_OAUTH_KEYSET invalid");
      await made.catch((error: unknown) => expect(JSON.stringify(error)).not.toContain("private-marker"));
    }
  });

  test("public_metadata_keeps_key_expiry_and_revocation_constraints", async () => {
    const active = await JoseKey.generate(["ES256"], "current-test");
    const old = await JoseKey.generate(["ES256"], "revoked-test");
    const now = Math.floor(Date.now() / 1000);
    const { metadata } = await createOAuthClient({
      ...baseOptions(),
      redirectUri: "https://unset.example/auth/callback",
      signingKeyset: new Secret(
        JSON.stringify({
          keys: [
            { ...active.privateJwk, nbf: now - 60, exp: now + 3600 },
            { ...old.privateJwk, revoked: { revoked_at: now - 30 } },
          ],
        }),
      ),
    });
    expect(metadata.jwks?.keys[0]).toMatchObject({ nbf: now - 60, exp: now + 3600 });
    expect(metadata.jwks?.keys[1]).toMatchObject({ revoked: { revoked_at: now - 30 } });
  });

  test("metadata_is_the_loopback_client", () => {
    const metadata = clientMetadata(REDIRECT);
    const clientId = new URL(metadata.client_id);
    expect(clientId.origin).toBe("http://localhost");
    expect(clientId.searchParams.get("scope")).toBe(SCOPE);
    expect(clientId.searchParams.getAll("redirect_uri")).toEqual([REDIRECT]);
    expect(metadata).toMatchObject({ scope: SCOPE, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
  });

  test("runtime_digests_and_keys", async () => {
    const runtime = runtimeImplementation(async (_name, fn) => fn());
    const digest = await runtime.digest(new TextEncoder().encode("abc"), { name: "sha256" });
    expect(Buffer.from(digest).toString("hex")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect((await runtime.getRandomValues(32)).length).toBe(32);
    const key = await runtime.createKey(["ES256"]);
    expect(key.algorithms).toContain("ES256");
    // A DPoP key survives the store's JWK round trip.
    const back = await JoseKey.fromJWK(JSON.parse(JSON.stringify(key.privateJwk)) as Record<string, unknown>);
    expect(back.publicJwk).toEqual(key.publicJwk);
  });

  test("oauth_fetch_refuses_an_oversized_body_before_the_library_parses_it", async () => {
    const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const huge = "x".repeat(1024 * 1024 + 1);
    let fetches = 0;
    let parsed = 0;
    const options = baseOptions();
    const { client } = await createOAuthClient({
      ...options,
      knownPds: () => undefined,
      identityResolver: identityOver({
        txt: async () => [`did=${did}`],
        fetch: plcAnswering(() => didDocument(did, "https://pds.example.com", ["alice.unset.sh"])),
      }).oauth,
      fetch: async () => {
        fetches += 1;
        return new Response(huge, { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    const original = JSON.parse;
    JSON.parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
      if (text.length > 1024 * 1024) parsed += 1;
      return original(text, reviver) as unknown;
    }) as typeof JSON.parse;
    let thrown: unknown;
    try {
      await client.authorize("alice.unset.sh");
    } catch (error) {
      thrown = error;
    } finally {
      JSON.parse = original;
    }
    const chain: unknown[] = [];
    let current = thrown;
    while (current instanceof Error && chain.length < 6) {
      chain.push(current);
      current = current.cause;
    }
    expect(chain.some((error) => error instanceof BodyTooLargeError)).toBe(true);
    expect(fetches).toBeGreaterThan(0);
    expect(parsed).toBe(0);
  });

  test("community grants take their own lock, apart from the members' sign-in lock", async () => {
    const taken: string[] = [];
    const lock =
      (kind: string) =>
      async <T>(name: string, fn: () => T | PromiseLike<T>) => {
        taken.push(`${kind} ${name}`);
        return fn();
      };
    const { client, clientFor } = await createOAuthClient({
      ...baseOptions(),
      requestLock: lock("member"),
      groupLock: lock("group"),
    });
    const GROUP = "did:plc:gggggggggggggggggggggggg";
    await clientFor(memory<SavedSession>()).revoke(GROUP);
    await client.revoke("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(taken).toEqual([
      `group @atproto-oauth-client-${GROUP}`,
      "member @atproto-oauth-client-did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    ]);
  });

  test("client_logs_deleted_sessions_by_reason_only", async () => {
    const logged: { event: LogEvent; fields: LogFields }[] = [];
    const record = (event: LogEvent, fields: LogFields = {}) => {
      logged.push({ event, fields });
    };
    const log: Logger = { info: record, warn: record, error: record, logError: () => undefined };
    const { client, onSessionDeleted } = await createOAuthClient({ ...baseOptions(), log });
    expect(String(client.clientMetadata.client_id)).toBe(clientMetadata(REDIRECT).client_id);
    onSessionDeleted("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", new Error("whatever"));
    expect(logged).toEqual([{ event: "oauth.session_deleted", fields: { reason: "other" } }]);
  });
});
