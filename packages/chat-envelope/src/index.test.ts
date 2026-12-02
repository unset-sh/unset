import { describe, expect, test } from "bun:test";
import { EnvelopeError, signEnvelope, verifyEnvelope } from "./index.ts";

const pair = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const keys = new Map([["api", pair.publicKey]]);
const now = new Date("2026-12-02T12:00:00Z");
const at = Math.floor(now.getTime() / 1000);
const body = { aud: "chat-admin", jti: crypto.randomUUID(), exp: at + 60, cmd: "create_account", user: "a".repeat(24) };

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => "accepted",
    (error: unknown) => (error instanceof EnvelopeError ? error.reason : "threw"),
  );

describe("envelopes", () => {
  test("a signed envelope verifies and carries its signed kid", async () => {
    const token = await signEnvelope(pair.privateKey, "api", body);
    expect(await verifyEnvelope(keys, token, "chat-admin", now)).toEqual({ ...body, kid: "api" });
  });

  test("the body is the JCS bytes: keys sorted, values as JSON writes them", async () => {
    const token = await signEnvelope(pair.privateKey, "api", { exp: 1, jti: "x".repeat(16), aud: "a", b: "é\n" });
    const json = Buffer.from(token.split(".")[0] ?? "", "base64url").toString();
    expect(json).toBe('{"aud":"a","b":"é\\n","exp":1,"jti":"xxxxxxxxxxxxxxxx","kid":"api"}');
  });

  test("an unknown key, another key's signature or a changed body is refused", async () => {
    expect(
      await refusal(verifyEnvelope(keys, await signEnvelope(pair.privateKey, "door", body), "chat-admin", now)),
    ).toBe("unknown_key");
    expect(
      await refusal(verifyEnvelope(keys, await signEnvelope(other.privateKey, "api", body), "chat-admin", now)),
    ).toBe("signature");
    const [, signature] = (await signEnvelope(pair.privateKey, "api", body)).split(".");
    const forged = Buffer.from(JSON.stringify({ ...body, kid: "api", user: "b".repeat(24) })).toString("base64url");
    expect(await refusal(verifyEnvelope(keys, `${forged}.${signature}`, "chat-admin", now))).toBe("signature");
  });

  test("another audience, an expired envelope or one living past 60 s is refused", async () => {
    const sign = (fields: object) => signEnvelope(pair.privateKey, "api", { ...body, ...fields });
    expect(await refusal(verifyEnvelope(keys, await sign({}), "chat-door", now))).toBe("audience");
    expect(await refusal(verifyEnvelope(keys, await sign({ exp: at - 1 }), "chat-admin", now))).toBe("time");
    expect(await refusal(verifyEnvelope(keys, await sign({ exp: at + 3600 }), "chat-admin", now))).toBe("time");
  });

  test("anything but body.signature of a flat object is malformed", async () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const token of [
      "",
      "a.b.c",
      "x".repeat(5000),
      `${encode([1])}.AA`,
      `${encode({ ...body, kid: "api", nested: { a: 1 } })}.AA`,
      `${encode({ ...body, kid: "api", jti: "short" })}.AA`,
      `${encode({ ...body, kid: "api", exp: 1.5 })}.AA`,
    ]) {
      expect(await refusal(verifyEnvelope(keys, token, "chat-admin", now))).toBe("malformed");
    }
  });

  test("signing refuses a value that is not a string or safe integer", async () => {
    const signing = signEnvelope(pair.privateKey, "api", { ...body, exp: 0.5 });
    expect(await signing.catch((error: unknown) => error)).toBeInstanceOf(TypeError);
  });
});
