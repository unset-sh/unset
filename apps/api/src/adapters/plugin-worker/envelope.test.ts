import { describe, expect, test } from "bun:test";
import { kidFor, signEnvelope, WORKER_ROLE } from "@unset-sh/chat-envelope";
import { createWorkerEnvelopeReader, signWorkerEnvelope, workerKeys } from "./envelope.ts";

const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const other = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
const bytes = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey));
const raw = bytes.toString("base64url");
const kid = await kidFor(WORKER_ROLE, bytes);
const otherKid = await kidFor(WORKER_ROLE, Buffer.from(await crypto.subtle.exportKey("raw", other.publicKey)));
const now = new Date("2026-12-09T12:00:00Z");
const exp = Math.floor(now.getTime() / 1000) + 60;
const read = createWorkerEnvelopeReader({ keys: await workerKeys([raw]), now: () => now });
const body = (fields: object = {}) => ({ aud: "plugin-worker-session", jti: "j".repeat(22), exp, ...fields });

describe("the plugin worker's envelope", () => {
  test("one the worker signed reads as its jti and exp", async () => {
    const envelope = await signWorkerEnvelope({ key: pair.privateKey, kid }, now);
    const asked = await read(envelope);
    expect(asked?.exp).toBe(exp);
    expect(asked?.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  test("the next key beside the current one is accepted while both are configured", async () => {
    const both = createWorkerEnvelopeReader({
      keys: await workerKeys([
        raw,
        Buffer.from(await crypto.subtle.exportKey("raw", other.publicKey)).toString("base64url"),
      ]),
      now: () => now,
    });
    expect(await both(await signWorkerEnvelope({ key: other.privateKey, kid: otherKid }, now))).not.toBeNull();
    expect(await read(await signWorkerEnvelope({ key: other.privateKey, kid: otherKid }, now))).toBeNull();
  });

  test("another role's kid, another key's signature, another audience, a late one or an extra field is refused", async () => {
    expect(await read(await signEnvelope(pair.privateKey, kid.replace(WORKER_ROLE, "door"), body()))).toBeNull();
    expect(await read(await signEnvelope(other.privateKey, kid, body()))).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, kid, body({ aud: "api" })))).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, kid, body({ exp: exp - 120 })))).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, kid, body({ cmd: "x" })))).toBeNull();
    expect(await read("not.an.envelope")).toBeNull();
    expect(await read(await signEnvelope(pair.privateKey, kid, body()))).toEqual({
      jti: "j".repeat(22),
      exp,
    });
  });
});
