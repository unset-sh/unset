// The API's chat keys and envelopes, checked with the verifier the door uses (packages/chat-envelope), and how the
// homeserver client reads Synapse's answers. Keys are generated per run; no real key is in the repository. Against a
// real Synapse: apps/chat-server-policy/test/server-ops.test.ts.
import { describe, expect, test } from "bun:test";
import { verifyEnvelope } from "@unset-sh/chat-envelope";
import type { Did } from "../../domains/identity/index.ts";
import type { Localpart } from "../../domains/chat/account.ts";
import { parseDoorState, ticketBody } from "../../domains/chat/ticket.ts";
import { createChatServer, createTicketSigner, ed25519KeyFile, importSigningKey } from "./index.ts";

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
      ticketBody(
        { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did, localpart: LOCAL, sessionRef: "r", state, gate: "passkey" },
        NOW,
      ),
    );
    const keys = new Map([["api", publicKey]]);
    const body = await verifyEnvelope(keys, ticket, "chat-door", NOW);
    expect(body).toMatchObject({ kid: "api", localpart: LOCAL, state, exp: NOW.getTime() / 1000 + 60 });
    // Past its 60 seconds, or for another audience, the door refuses it.
    await expect(verifyEnvelope(keys, ticket, "chat-door", new Date(NOW.getTime() + 61_000))).rejects.toThrow("time");
    await expect(verifyEnvelope(keys, ticket, "chat-server", NOW)).rejects.toThrow("audience");
    // Another key does not open it.
    await expect(
      verifyEnvelope(new Map([["api", (await pair()).publicKey]]), ticket, "chat-door", NOW),
    ).rejects.toThrow("signature");
  });
});

describe("createChatServer", () => {
  const server = async (answer: (path: string, body: Record<string, unknown>) => Response) => {
    const { privateKey, publicKey } = await pair();
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const chat = createChatServer({
      origin: "http://synapse:8008",
      sign: createTicketSigner(privateKey),
      now: () => NOW,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const body = init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>);
        sent.push({ path, body });
        return answer(path, body);
      },
    });
    return { chat, sent, publicKey };
  };

  test("signs in on the device with a server ticket for the homeserver, then logs it out", async () => {
    const { chat, sent, publicKey } = await server((path) =>
      path.endsWith("/login") ? Response.json({ access_token: "t" }) : Response.json({}),
    );
    expect(await chat.endDevice(LOCAL, "ABCDEFGHIJ012345")).toBe(true);
    expect(sent.map((s) => s.path)).toEqual(["/_matrix/client/v3/login", "/_matrix/client/v3/logout"]);
    const login = sent[0]?.body ?? {};
    expect(login).toMatchObject({
      type: "org.unset.ticket",
      identifier: { type: "m.id.user", user: LOCAL },
      device_id: "ABCDEFGHIJ012345",
    });
    const ticket = await verifyEnvelope(new Map([["api", publicKey]]), String(login.ticket), "chat-server", NOW);
    expect(Object.keys(ticket).sort()).toEqual(["aud", "exp", "jti", "kid", "localpart"]);
    expect(ticket.localpart).toBe(LOCAL);
  });

  test("creating the user is a sign-in on a fresh device, logged out at once, so no device is left", async () => {
    const { chat, sent } = await server((path) =>
      path.endsWith("/login") ? Response.json({ access_token: "t" }) : Response.json({}),
    );
    expect(await chat.create(LOCAL)).toBe(true);
    expect(sent.map((s) => s.path)).toEqual(["/_matrix/client/v3/login", "/_matrix/client/v3/logout"]);
    expect(sent[0]?.body).toMatchObject({ type: "org.unset.ticket", identifier: { user: LOCAL } });
    expect(String(sent[0]?.body.device_id)).toMatch(/^[A-Z0-9]{16}$/);
    const down = await server(() => Response.json({}, { status: 502 }));
    expect(await down.chat.create(LOCAL)).toBe(false);
  });

  test("an account Synapse deactivated has nothing to end; a refusal, an error or no answer is false", async () => {
    const deactivated = await server(() => Response.json({ errcode: "M_USER_DEACTIVATED" }, { status: 403 }));
    expect(await deactivated.chat.endDevices(LOCAL)).toBe(true);
    expect(await deactivated.chat.deactivate(LOCAL)).toBe(true);
    const refused = await server(() => Response.json({ errcode: "M_FORBIDDEN" }, { status: 403 }));
    expect(await refused.chat.endDevice(LOCAL, "ABCDEFGHIJ012345")).toBe(false);
    const down = await server(() => {
      throw new Error("connection refused");
    });
    expect(await down.chat.deactivate(LOCAL)).toBe(false);
  });
});
