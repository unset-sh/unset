// The API's chat keys and envelopes, checked with the verifier chat-admin and the door use (packages/chat-envelope).
// Keys are generated per run; no real key is in the repository.
import { describe, expect, test } from "bun:test";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import type { Did } from "../../domains/identity/index.ts";
import type { Localpart } from "../../domains/chat/account.ts";
import { parseDoorState, ticketBody } from "../../domains/chat/ticket.ts";
import {
  createChatAdmin,
  createChatDeactivation,
  createTicketSigner,
  ed25519KeyFile,
  importSigningKey,
} from "./index.ts";

const pair = () => crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
const pemOf = async (key: CryptoKey) =>
  `-----BEGIN PRIVATE KEY-----\n${Buffer.from(await crypto.subtle.exportKey("pkcs8", key)).toString("base64")}\n-----END PRIVATE KEY-----\n`;
const LOCAL = "d".repeat(24) as Localpart;
const NOW = new Date("2026-12-02T12:00:00Z");

describe("ed25519KeyFile", () => {
  test("takes an Ed25519 PKCS #8 PEM and nothing else", async () => {
    const field = ed25519KeyFile();
    const pem = await pemOf((await pair()).privateKey);
    expect(field.parse(pem)?.reveal()).toBe(pem);
    const p256 = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
    ])) as CryptoKeyPair;
    expect(field.parse(await pemOf(p256.privateKey))).toBeUndefined();
    expect(field.parse("not a key")).toBeUndefined();
  });

  test("imports to a signing key the matching public key verifies", async () => {
    const { privateKey, publicKey } = await pair();
    const parsed = ed25519KeyFile().parse(await pemOf(privateKey));
    if (parsed === undefined) throw new Error("key refused");
    const signer = createTicketSigner(await importSigningKey(parsed));
    const state = parseDoorState("S".repeat(43));
    if (state === null) throw new Error("state");
    const ticket = await signer(
      ticketBody({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did, localpart: LOCAL, sessionRef: "r", state }, NOW),
    );
    const keys = new Map([["api", publicKey]]);
    const body = await verifyEnvelope(keys, ticket, "chat-door", NOW);
    expect(body).toMatchObject({ kid: "api", localpart: LOCAL, state, exp: NOW.getTime() / 1000 + 60 });
    // Past its 60 seconds, or for another audience, the door refuses it.
    await expect(verifyEnvelope(keys, ticket, "chat-door", new Date(NOW.getTime() + 61_000))).rejects.toThrow("time");
    await expect(verifyEnvelope(keys, ticket, "chat-admin", NOW)).rejects.toThrow("audience");
    // Another key, such as chat-admin's envelope key, does not open it.
    await expect(
      verifyEnvelope(new Map([["api", (await pair()).publicKey]]), ticket, "chat-door", NOW),
    ).rejects.toThrow("signature");
  });
});

describe("createChatAdmin", () => {
  test("posts a create_account envelope chat-admin verifies, and 200 is created", async () => {
    const { privateKey, publicKey } = await pair();
    const sent: { url: string; init: RequestInit }[] = [];
    const create = createChatAdmin({
      origin: "http://chat-admin:8090",
      key: privateKey,
      now: () => NOW,
      fetcher: (async (url: string, init: RequestInit) => {
        sent.push({ url, init });
        return new Response(JSON.stringify({ created: true }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await create(LOCAL)).toBe(true);
    expect(sent[0]?.url).toBe("http://chat-admin:8090/commands");
    const { envelope } = JSON.parse(String(sent[0]?.init.body)) as { envelope: string };
    const body = await verifyEnvelope(new Map([["api", publicKey]]), envelope, "chat-admin", NOW);
    expect(Object.keys(body).sort()).toEqual(["aud", "cmd", "exp", "jti", "kid", "user"]);
    expect(body).toMatchObject({ cmd: "create_account", user: LOCAL, kid: "api" });
  });

  test("any other answer, or none, is not created", async () => {
    const { privateKey } = await pair();
    for (const fetcher of [
      async () => new Response(JSON.stringify({ code: "unavailable" }), { status: 503 }),
      async () => new Response(JSON.stringify({ code: "quota" }), { status: 429 }),
      async () => {
        throw new Error("connection refused");
      },
    ]) {
      const create = createChatAdmin({
        origin: "http://chat-admin:8090",
        key: privateKey,
        fetcher: fetcher as unknown as typeof fetch,
      });
      expect(await create(LOCAL)).toBe(false);
    }
  });
});

describe("createChatDeactivation", () => {
  test("posts a deactivate envelope for the localpart, and only 200 is done", async () => {
    const { privateKey, publicKey } = await pair();
    const sent: RequestInit[] = [];
    for (const [status, done] of [
      [200, true],
      [503, false],
      [409, false],
    ] as const) {
      const deactivate = createChatDeactivation({
        origin: "http://chat-admin:8090",
        key: privateKey,
        now: () => NOW,
        fetcher: (async (_url: string, init: RequestInit) => {
          sent.push(init);
          return new Response("{}", { status });
        }) as unknown as typeof fetch,
      });
      expect(await deactivate(LOCAL)).toBe(done);
    }
    const { envelope } = JSON.parse(String(sent[0]?.body)) as { envelope: string };
    const body = await verifyEnvelope(new Map([["api", publicKey]]), envelope, "chat-admin", NOW);
    expect(body).toMatchObject({ cmd: "deactivate", user: LOCAL, kid: "api" });
  });
});
