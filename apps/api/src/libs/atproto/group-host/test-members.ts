// Test support for wiring/test-group-host.ts, where the atproto packages may be used: members' keys, with the service
// auth their PDS would sign, and unset's OAuth client with a key of its own.
import { randomBytes } from "node:crypto";
import { Secp256k1Keypair } from "@atproto/crypto";
import { JoseKey } from "@atproto/jwk-jose";
import { Secret } from "@unset-sh/server-kit";
import type { Did } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import type { Fetch } from "../../egress/index.ts";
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
export async function testClient(fetch: Fetch, log: Logger) {
  const key = await JoseKey.generate(["ES256"], "check");
  const nothing = { get: () => Promise.resolve(undefined), set: async () => {}, del: async () => {} };
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.test/auth/callback",
    signingKeyset: new Secret(JSON.stringify({ keys: [key.privateJwk] })),
    stateStore: nothing,
    sessionStore: nothing,
    requestLock: async (_name, work) => work(),
    fetch,
    identityResolver: { resolve: () => Promise.reject(new Error("no one signs in here")) },
    knownPds: () => undefined,
    log,
  });
  return client;
}
