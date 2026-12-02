import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvelopeBody, signEnvelope } from "@unset-sh/chat-envelope";
import { createQuotas, sessionScope } from "./commands.ts";
import { openJtiStore } from "./jti.ts";
import { type Mas, MasUnavailable } from "./mas.ts";
import { createLogger, createServer } from "./server.ts";

const generate = async () => (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const api = await generate();
const door = await generate();
const tickets = await generate();
const keys = new Map([
  ["api", api.publicKey],
  ["door", door.publicKey],
]);
const NOW = Date.parse("2026-12-02T12:00:00Z");
const USER = "a".repeat(24);
const OTHER = "b".repeat(24);
const USER_ID = "01JDXQ7Y3Z8K4M2N6P9R0S1T2V";
const OTHER_ID = "01JDXQ7Y3Z8K4M2N6P9R0S1T3W";
const SESSION_ID = "01JDXQ7Y3Z8K4M2N6P9R0S1T4X";

let calls: { op: string; args: unknown[] }[];
let masDown: boolean;
const mas: Mas = {
  createUser: (...args) => record("createUser", args, "exists" as const),
  findUser: (...args) => record("findUser", args, { id: args[0] === OTHER ? OTHER_ID : USER_ID, active: true }),
  mintSession: (...args) => record("mintSession", args, { id: USER_ID, token: "tok" }),
  sessionActor: (...args) => record("sessionActor", args, args[0] === SESSION_ID ? USER_ID : null),
  revokeSession: (...args) => record("revokeSession", args, undefined),
};
function record<T>(op: string, args: unknown[], answer: T): Promise<T> {
  if (masDown) return Promise.reject(new MasUnavailable("connect"));
  calls.push({ op, args });
  return Promise.resolve(answer);
}

let app: ReturnType<typeof createServer>;
beforeEach(() => {
  calls = [];
  masDown = false;
  const jti = openJtiStore(join(mkdtempSync(join(tmpdir(), "chat-admin-")), "jti"), new Date(NOW));
  const log = createLogger({ service: "chat-admin", commit: "0".repeat(40), env: "test", write: () => undefined });
  const ticketKeys = new Map([["api", tickets.publicKey]]);
  app = createServer({ keys, ticketKeys, mas, jti, quotas: createQuotas(), ttlSeconds: 600, now: () => NOW, log });
});

const envelope = (key: CryptoKey, kid: string, fields: Record<string, string | number>) => {
  const body: EnvelopeBody = {
    aud: "chat-admin",
    jti: crypto.randomUUID(),
    exp: NOW / 1000 + 60,
    ...(fields.cmd === "mint_session" ? {} : { user: USER }),
    ...fields,
  };
  return signEnvelope(key, kid, body);
};
/** The API's sign-in ticket for `localpart`, as the browser hands it to the door (packages/chat-envelope readTicket). */
const ticketFor = (localpart: string, fields: Record<string, string | number> = {}, key = tickets.privateKey) =>
  signEnvelope(key, "api", {
    aud: "chat-door",
    jti: crypto.randomUUID(),
    exp: NOW / 1000 + 60,
    did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    localpart,
    sessionRef: "R".repeat(43),
    state: "S".repeat(43),
    ...fields,
  });
const mint = async (ticket: string, fields: Record<string, string> = {}) =>
  send(await envelope(door.privateKey, "door", { cmd: "mint_session", deviceId: "ABCDEFGHIJ", ticket, ...fields }));
const send = async (token: string) => {
  const response = await app.handle(
    new Request("http://chat-admin/commands", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope: token }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

describe("POST /commands", () => {
  test("a valid envelope runs its command; MAS already holding the account is still ok", async () => {
    expect(await send(await envelope(api.privateKey, "api", { cmd: "create_account" }))).toEqual({
      status: 200,
      body: { created: false },
    });
    expect(calls).toEqual([{ op: "createUser", args: [USER] }]);
  });

  test("a mint is for the ticket's member, uses the constant scope and always sets expires_in", async () => {
    const answer = await mint(await ticketFor(OTHER));
    expect(answer).toEqual({
      status: 200,
      body: { token: "tok", sessionId: USER_ID, expiresAt: new Date(NOW + 600_000).toISOString() },
    });
    expect(calls[0]).toEqual({ op: "findUser", args: [OTHER] });
    expect(calls.at(-1)).toEqual({ op: "mintSession", args: [OTHER_ID, sessionScope("ABCDEFGHIJ"), 600] });
    expect(sessionScope("ABCDEFGHIJ")).toBe("urn:matrix:client:api:* urn:matrix:client:device:ABCDEFGHIJ");
  });

  test("the door cannot name the member of a mint: a user field is 400, and a ticket it did not get is 401", async () => {
    expect((await mint(await ticketFor(USER), { user: OTHER })).status).toBe(400);
    expect(
      (
        await send(
          await envelope(door.privateKey, "door", { cmd: "mint_session", deviceId: "ABCDEFGHIJ", user: OTHER }),
        )
      ).status,
    ).toBe(400);
    // Signed by any key but the API's ticket key, for another audience, past its life, or not a ticket at all.
    for (const ticket of [
      await ticketFor(OTHER, {}, door.privateKey),
      await ticketFor(OTHER, {}, api.privateKey),
      await ticketFor(OTHER, { aud: "chat-admin" }),
      await ticketFor(OTHER, { exp: NOW / 1000 - 1 }),
      await ticketFor(OTHER, { cmd: "end_sessions" }),
      "a.b.c",
    ]) {
      expect(await mint(ticket)).toEqual({ status: 401, body: { code: "ticket" } });
    }
    expect(calls).toEqual([]);
  });

  test("a ticket mints once: the same ticket in a new envelope is 409", async () => {
    const ticket = await ticketFor(USER);
    expect((await mint(ticket)).status).toBe(200);
    expect(await mint(ticket)).toEqual({ status: 409, body: { code: "replay" } });
    expect(calls.filter((c) => c.op === "mintSession")).toHaveLength(1);
  });

  test("a revoke ends only a session of the member it names; an unknown session is already ended", async () => {
    const revoke = async (user: string, sessionId: string) =>
      send(await envelope(door.privateKey, "door", { cmd: "revoke_session", user, sessionId }));
    expect(await revoke(OTHER, SESSION_ID)).toEqual({ status: 409, body: { code: "not_owner" } });
    expect(calls.some((c) => c.op === "revokeSession")).toBe(false);
    expect(await revoke(USER, OTHER_ID)).toEqual({ status: 200, body: {} });
    expect(calls.some((c) => c.op === "revokeSession")).toBe(false);
    expect(await revoke(USER, SESSION_ID)).toEqual({ status: 200, body: {} });
    expect(calls.at(-1)).toEqual({ op: "revokeSession", args: [SESSION_ID] });
  });

  test("a reused jti is 409 and runs nothing the second time", async () => {
    const token = await envelope(api.privateKey, "api", { cmd: "create_account" });
    expect((await send(token)).status).toBe(200);
    expect(await send(token)).toEqual({ status: 409, body: { code: "replay" } });
    expect(calls.filter((c) => c.op === "createUser")).toHaveLength(1);
  });

  test("an expired envelope, another audience or an unknown signature is 401", async () => {
    expect(
      (await send(await envelope(api.privateKey, "api", { cmd: "create_account", exp: NOW / 1000 - 1 }))).status,
    ).toBe(401);
    expect(
      (await send(await envelope(api.privateKey, "api", { cmd: "create_account", aud: "chat-door" }))).status,
    ).toBe(401);
    expect((await send(await envelope(door.privateKey, "api", { cmd: "create_account" }))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  test("the door's key signing an account command is 403, and the API's signing a mint too", async () => {
    expect(await send(await envelope(door.privateKey, "door", { cmd: "create_account" }))).toEqual({
      status: 403,
      body: { code: "signer" },
    });
    const ticket = await ticketFor(USER);
    expect(
      (await send(await envelope(api.privateKey, "api", { cmd: "mint_session", deviceId: "ABCDEFGHIJ", ticket })))
        .status,
    ).toBe(403);
    expect(calls).toEqual([]);
  });

  test("unknown commands, extra fields and a device id that could widen the scope are 400", async () => {
    for (const fields of [
      { cmd: "grant_admin" },
      { cmd: "lock" },
      { cmd: "deactivate" },
      { cmd: "create_account", deviceId: "ABCDEFGHIJ" },
      { cmd: "mint_session", deviceId: "ABCDEFGHIJ urn:mas:admin", ticket: "a.b.c" },
      { cmd: "create_account", user: "did:plc:abc" },
    ]) {
      const key = fields.cmd === "mint_session" ? door : api;
      expect((await send(await envelope(key.privateKey, key === door ? "door" : "api", fields))).status).toBe(400);
    }
    const bad = await app.handle(new Request("http://chat-admin/commands", { method: "POST", body: "{" }));
    expect(bad.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("past the per-account quota the command is 429", async () => {
    const statuses = [];
    for (let i = 0; i < 4; i++)
      statuses.push((await send(await envelope(api.privateKey, "api", { cmd: "create_account" }))).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  test("MAS down is 503 with no detail", async () => {
    masDown = true;
    expect(await send(await envelope(api.privateKey, "api", { cmd: "create_account" }))).toEqual({
      status: 503,
      body: { code: "unavailable" },
    });
  });
});
