// The one conversion between the library's session and what the stores keep, against a session written down as JSON, so a
// library update that reads a stored key another way fails here and not at every member's next request.
// The key is the example EC key of RFC 7517 appendix A.2; it signs nothing real.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { JoseKey } from "@atproto/jwk-jose";
import { keyOfSet, openedSession, savedSession, type SavedSession } from "./oauth-client.ts";

const PUBLIC = {
  kty: "EC",
  crv: "P-256",
  x: "MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4",
  y: "4Etl6SRW2YiLUrN5vfvVHuhp7x8PxltmWWlbbM4IFyM",
};
const STORED = JSON.stringify({
  authMethod: { method: "private_key_jwt", kid: "client-key" },
  tokenSet: {
    iss: "https://pds.example",
    sub: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    aud: "https://pds.example",
    scope: "atproto",
    access_token: "at",
    refresh_token: "rt",
    token_type: "DPoP",
    expires_at: "2030-01-01T00:00:00.000Z",
  },
  dpopJwk: { ...PUBLIC, d: "870MB6gfuTJ4HtUnUvYMyJpr5eUZNP4Bk43bVdj3eAE" },
});
const stored = () => JSON.parse(STORED) as SavedSession;

test("a stored session opens with its own DPoP key, which signs a proof its public half verifies", async () => {
  const { dpopKey, tokenSet } = await openedSession(stored());
  expect(tokenSet).toEqual(stored().tokenSet);
  expect(dpopKey.bareJwk).toMatchObject(PUBLIC);
  const proof = await dpopKey.createJwt({ alg: "ES256", typ: "dpop+jwt" }, { htm: "GET", htu: "https://pds.example/" });
  const { payload } = await (await JoseKey.fromJWK({ ...PUBLIC, alg: "ES256" })).verifyJwt(proof);
  expect(payload).toMatchObject({ htm: "GET", htu: "https://pds.example/" });
});

test("storing it again keeps the key, so a renewal stays bound to the same one", async () => {
  const again = savedSession(await openedSession(stored()));
  expect(JSON.parse(JSON.stringify(again))).toEqual(again);
  expect(again.dpopJwk).toMatchObject(stored().dpopJwk);
  expect(keyOfSet(again)).toBe(keyOfSet(stored()));
  // RFC 7638 §3: the members in this order, no spaces. The server binds the token to this thumbprint.
  const thumbprint = (jwk: typeof PUBLIC) =>
    createHash("sha256")
      .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
      .digest("base64url");
  expect(thumbprint(again.dpopJwk as typeof PUBLIC)).toBe(thumbprint(PUBLIC));
});
