import { describe, expect, test } from "bun:test";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { createWorkerEnvelopeReader, signWorkerEnvelope, workerKeys } from "./envelope.ts";

const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const raw = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
const now = new Date("2026-12-09T12:00:00Z");
const exp = Math.floor(now.getTime() / 1000) + 60;
const read = createWorkerEnvelopeReader({ keys: await workerKeys(raw), now: () => now });
const body = (fields: object = {}) => ({ aud: "plugin-worker-session", jti: "j".repeat(22), exp, ...fields });

describe("the plugin worker's envelope", () => {
  test("one the worker signed reads as its jti and exp", async () => {
    const envelope = await signWorkerEnvelope(pair.privateKey, now);
    const asked = await read(envelope);
    expect(asked?.exp).toBe(exp);
    expect(asked?.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  test("another kid, another key's signature, another audience, a late one or an extra field is refused", async () => {
    expect(await read(await signEnvelope(pair.privateKey, "door", body()))).toBeNull();
    expect(await read(await signEnvelope(other.privateKey, "plugin-worker", body()))).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, "plugin-worker", body({ aud: "api" })))).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, "plugin-worker", body({ exp: exp - 120 })))).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, "plugin-worker", body({ cmd: "x" })))).toBeNull();
    expect(await read("not.an.envelope")).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, "plugin-worker", body()))).toEqual({
      jti: "j".repeat(22),
      exp,
    });
  });
});
