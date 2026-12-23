// Test support for wiring/test-group-host.ts, where the atproto packages may be used: members' keys, with the service
// auth their PDS would sign, and unset's OAuth client with a key of its own.
import { createHash, randomBytes } from "node:crypto";
import { Secp256k1Keypair } from "@atproto/crypto";
import { JoseKey } from "@atproto/jwk-jose";
import { Secret } from "@unset-sh/server-kit";
import type { Did } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import type { Fetch } from "../../egress/index.ts";
import type { Identity } from "../identity.ts";
import { createOAuthClient } from "../oauth/oauth-client.ts";

const base64url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

/** Members made for a test, each with a signing key; `audience` is the host their service auth is for. */
export function testMembers(audience: string) {
  const keys = new Map<Did, Secp256k1Keypair>();
  return {
    /** A new member, and the public key their DID document names. */
    make: async (): Promise<{ did: Did; publicKey: string }> => {
      const key = await Secp256k1Keypair.create();
      const name = Array.from(randomBytes(24), (byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte % 32]).join("");
      const did = `did:plc:${name}` as Did;
      keys.set(did, key);
      return { did, publicKey: key.did() };
    },
    serviceAuth: async (member: Did, lxm: string): Promise<string> => {
      const key = keys.get(member);
      if (key === undefined) throw new Error("not a member of this check");
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: member, aud: audience, lxm, iat: now, exp: now + 60, jti: randomBytes(16).toString("hex") };
      const signed = [{ typ: "JWT", alg: key.jwtAlg }, claims].map((part) => base64url(JSON.stringify(part))).join(".");
      return `${signed}.${base64url(await key.sign(Buffer.from(signed)))}`;
    },
  };
}

/** unset's OAuth client as the API makes it, for calls that sign nobody in. */
export async function testClient(
  fetch: Fetch,
  log: Logger,
  identityResolver: Identity["oauth"] = { resolve: () => Promise.reject(new Error("no one signs in here")) },
) {
  const key = await JoseKey.generate(["ES256"], "check");
  const nothing = { get: () => Promise.resolve(undefined), set: async () => {}, del: async () => {} };
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.test/auth/callback",
    signingKeyset: new Secret(JSON.stringify({ keys: [key.privateJwk] })),
    stateStore: nothing,
    sessionStore: nothing,
    requestLock: async (_name, work) => work(),
    fetch,
    identityResolver,
    knownPds: () => undefined,
    log,
  });
  return client;
}

/**
 * An app of the host's own kind on this machine (its loopback client), which holds a grant as unset does: a DPoP key,
 * and requests signed with it. `send` answers the host's nonce challenge once.
 */
export async function testApp(host: URL, ask: Fetch) {
  const key = await JoseKey.generate(["ES256"], "app");
  let nonce: string | undefined;
  const once = async (path: string, init: RequestInit, token?: string) => {
    const claims = {
      htm: init.method ?? "GET",
      htu: new URL(path.split("?")[0] ?? "", host).href,
      iat: Math.floor(Date.now() / 1000),
      jti: randomBytes(16).toString("hex"),
      ...(nonce === undefined ? {} : { nonce }),
      ...(token === undefined ? {} : { ath: base64url(createHash("sha256").update(token).digest()) }),
    };
    const proof = await key.createJwt({ alg: "ES256", typ: "dpop+jwt", jwk: key.publicJwk }, claims);
    const headers = new Headers(init.headers);
    headers.set("dpop", proof);
    if (token !== undefined) headers.set("authorization", `DPoP ${token}`);
    const response = await ask(new URL(path, host), { ...init, headers });
    nonce = response.headers.get("dpop-nonce") ?? nonce;
    return response;
  };
  const send = async (path: string, init: RequestInit, token?: string) => {
    const response = await once(path, init, token);
    const refused = response.status === 400 || response.status === 401 ? await response.clone().text() : "";
    return refused.includes("use_dpop_nonce") ? once(path, init, token) : response;
  };
  return { clientId: "http://localhost", send };
}
