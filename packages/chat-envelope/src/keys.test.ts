// Key ids from public keys: signer and reader compute the same kid, a role holds one or two keys, and a reader
// refuses a kid of another role or a key that was removed.
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { EnvelopeError, signEnvelope, verifyEnvelope } from "./index.ts";
import { DOOR_ROLE, ERASE_ROLE, kidFor, roleOf, signingKey, verifyKeys } from "./keys.ts";

const now = new Date("2026-12-14T12:00:00Z");
const body = { aud: "chat-server", jti: "j".repeat(22), exp: Math.floor(now.getTime() / 1000) + 30 };

function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = String(publicKey.export({ format: "jwk" }).x);
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), raw };
}

const refusal = (pending: Promise<unknown>) =>
  pending.then(
    () => "verified",
    (error: unknown) => (error instanceof EnvelopeError ? error.reason : String(error)),
  );

describe("key ids", () => {
  test("a kid is the role and the first 8 hex of SHA-256 of the raw public key, alike for signer and reader", async () => {
    const { pem, raw } = newKey();
    const bytes = Buffer.from(raw, "base64url");
    const expected = `door.${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 8)}`;
    expect(await kidFor(DOOR_ROLE, bytes)).toBe(expected);
    expect((await signingKey(DOOR_ROLE, pem)).kid).toBe(expected);
    expect([...(await verifyKeys(DOOR_ROLE, [raw])).keys()]).toEqual([expected]);
    expect(roleOf(expected)).toBe("door");
    expect([roleOf("door"), roleOf("door.0A1B2C3D"), roleOf("door.0a1b2c")]).toEqual([undefined, undefined, undefined]);
  });

  test("a reader holding two keys of a role verifies envelopes signed by either", async () => {
    const [current, next] = [newKey(), newKey()];
    const keys = await verifyKeys(DOOR_ROLE, [current.raw, next.raw]);
    for (const { pem } of [current, next]) {
      const signer = await signingKey(DOOR_ROLE, pem);
      const verified = await verifyEnvelope(keys, await signEnvelope(signer.key, signer.kid, body), "chat-server", now);
      expect(roleOf(verified.kid)).toBe(DOOR_ROLE);
    }
  });

  test("a removed key is refused, and a third role's kid is not the expected role", async () => {
    const [kept, removed] = [newKey(), newKey()];
    const keys = await verifyKeys(DOOR_ROLE, [kept.raw]);
    const old = await signingKey(DOOR_ROLE, removed.pem);
    expect(await refusal(verifyEnvelope(keys, await signEnvelope(old.key, old.kid, body), "chat-server", now))).toBe(
      "unknown_key",
    );
    const erase = await signingKey(ERASE_ROLE, kept.pem);
    expect(
      await refusal(verifyEnvelope(keys, await signEnvelope(erase.key, erase.kid, body), "chat-server", now)),
    ).toBe("unknown_key");
    const both = new Map([...keys, ...(await verifyKeys(ERASE_ROLE, [removed.raw]))]);
    const eraser = await signingKey(ERASE_ROLE, removed.pem);
    const verified = await verifyEnvelope(both, await signEnvelope(eraser.key, eraser.kid, body), "chat-server", now);
    expect(roleOf(verified.kid)).not.toBe(DOOR_ROLE);
  });

  test("none, three, or a malformed public key, and a key that is not Ed25519, are refused", async () => {
    const { raw } = newKey();
    for (const list of [[], [raw, raw, raw], ["short"]]) {
      expect(await refusal(verifyKeys(DOOR_ROLE, list))).toContain("one or two raw Ed25519 public keys");
    }
    const rsa = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
    expect(await refusal(signingKey(DOOR_ROLE, rsa.toString()))).toContain("not an Ed25519 private key");
  });
});
