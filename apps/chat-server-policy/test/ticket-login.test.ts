// The ticket sign-in (unset_chat_policy/ticket_login.py), black-box against Synapse from the root compose.yaml's
// `chat` profile, with SYNAPSE_URL: what each login type takes and refuses, the device id, and a cross-signing reset's
// user-interactive auth. Ending devices and deleting accounts are the API's adapter's (apps/api adapters/chat-server).
import { describe, expect, test } from "bun:test";
import {
  doorEnvelope,
  doorLogin,
  matrix,
  newDeviceId,
  newLocalpart,
  serverAuth,
  serverTicket,
  signIn,
  signInTicket,
} from "./ticket.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "")
  throw new Error("ticket-login.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml, profile chat)");

const call = (method: string, path: string, body?: unknown, token?: string) =>
  matrix(SYNAPSE, method, path, body, token);
const login = (body: unknown) => call("POST", "/login", body);
const refused = { status: 403, errcode: "M_FORBIDDEN" };
const outcome = ({ status, body }: { status: number; body: Record<string, unknown> }) => ({
  status,
  errcode: body.errcode,
});
const now = () => Math.floor(Date.now() / 1000);

describe("a door sign-in", () => {
  test("the first one makes the account, with the door's device id", async () => {
    const localpart = newLocalpart();
    const deviceId = newDeviceId();
    const me = await signIn(SYNAPSE, localpart, deviceId);
    expect(me.userId).toBe(`@${localpart}:unset.test`);
    expect(me.deviceId).toBe(deviceId);
    expect((await call("GET", "/account/whoami", undefined, me.token)).body).toMatchObject({
      user_id: me.userId,
      device_id: deviceId,
    });
  });

  test("a second sign-in with the same device id keeps the device", async () => {
    const first = await signIn(SYNAPSE);
    const again = await signIn(SYNAPSE, first.localpart, first.deviceId);
    expect(again.deviceId).toBe(first.deviceId);
    const devices = (await call("GET", "/devices", undefined, again.token)).body.devices as { device_id: string }[];
    expect(devices.map((d) => d.device_id)).toEqual([first.deviceId]);
  });

  test("a ticket signs in once, whatever envelope carries it", async () => {
    const localpart = newLocalpart();
    const ticket = await signInTicket(localpart);
    const envelope = await doorEnvelope(ticket);
    expect((await login(await doorLogin(localpart, newDeviceId(), envelope))).status).toBe(200);
    expect(outcome(await login(await doorLogin(localpart, newDeviceId(), envelope)))).toEqual(refused);
    const rewrapped = await doorEnvelope(ticket);
    expect(outcome(await login(await doorLogin(localpart, newDeviceId(), rewrapped)))).toEqual(refused);
  });

  test("an expired ticket, one living too long, another audience, an extra field or another member is refused", async () => {
    const localpart = newLocalpart();
    const attempt = async (ticket: string, as = localpart) =>
      outcome(await login(await doorLogin(as, newDeviceId(), await doorEnvelope(ticket))));
    expect(await attempt(await signInTicket(localpart, { exp: now() - 1 }))).toEqual(refused);
    expect(await attempt(await signInTicket(localpart, { exp: now() + 600 }))).toEqual(refused);
    expect(await attempt(await signInTicket(localpart, { aud: "chat-server" }))).toEqual(refused);
    expect(await attempt(await signInTicket(localpart, { extra: "x" }))).toEqual(refused);
    expect(await attempt(await signInTicket(localpart), newLocalpart())).toEqual(refused);
    // The door's own envelope is held to the same rules.
    const stale = await doorEnvelope(await signInTicket(localpart), { exp: now() - 1 });
    expect(outcome(await login(await doorLogin(localpart, newDeviceId(), stale)))).toEqual(refused);
  });

  test("a ticket without the door's envelope is refused: one carried off to another browser cannot sign in here", async () => {
    const localpart = newLocalpart();
    expect(outcome(await login(await serverAuth(localpart, await signInTicket(localpart))))).toEqual(refused);
    // Nor does a ticket pass as the door's envelope, or a server ticket inside one.
    const asEnvelope = await doorLogin(localpart, newDeviceId(), await signInTicket(localpart));
    expect(outcome(await login(asEnvelope))).toEqual(refused);
    const inside = await doorLogin(localpart, newDeviceId(), await doorEnvelope(await serverTicket(localpart)));
    expect(outcome(await login(inside))).toEqual(refused);
  });

  test("no password and no other login type", async () => {
    const flows = (await call("GET", "/login")).body.flows as { type: string }[];
    expect(flows.map((f) => f.type).sort()).toEqual([
      "m.login.application_service",
      "org.unset.door",
      "org.unset.ticket",
    ]);
    const password = {
      type: "m.login.password",
      identifier: { type: "m.id.user", user: newLocalpart() },
      password: "x",
    };
    expect((await login(password)).status).toBeGreaterThanOrEqual(400);
  });
});

describe("the API's server ticket", () => {
  test("signs in once, and only for its own audience", async () => {
    const localpart = newLocalpart();
    const ticket = await serverTicket(localpart);
    expect((await login({ ...(await serverAuth(localpart, ticket)), device_id: newDeviceId() })).status).toBe(200);
    expect(outcome(await login(await serverAuth(localpart, ticket)))).toEqual(refused);
    const wrong = await serverTicket(localpart, { aud: "chat-door" });
    expect(outcome(await login(await serverAuth(localpart, wrong)))).toEqual(refused);
  });
});

describe("user-interactive auth", () => {
  /** A cross-signing master key as a client uploads one; Synapse checks its form, not its signature. */
  const masterKey = (userId: string) => {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
      .toString("base64")
      .replace(/=+$/, "");
    return { user_id: userId, usage: ["master"], keys: { [`ed25519:${key}`]: key } };
  };

  test("a cross-signing reset is offered only the two ticket types, and passes with a server ticket", async () => {
    const me = await signIn(SYNAPSE);
    const upload = (body: object) => call("POST", "/keys/device_signing/upload", body, me.token);
    // The first upload needs no user-interactive auth (MSC3967).
    expect((await upload({ master_key: masterKey(me.userId) })).status).toBe(200);
    const reset = masterKey(me.userId);
    const asked = await upload({ master_key: reset });
    expect(asked.status).toBe(401);
    const flows = asked.body.flows as { stages: string[] }[];
    expect(flows.map((f) => f.stages.join()).sort()).toEqual(["org.unset.door", "org.unset.ticket"]);
    const session = asked.body.session;
    const other = await serverAuth(newLocalpart());
    expect(outcome(await upload({ master_key: reset, auth: { ...other, session } }))).toEqual(refused);
    expect((await upload({ master_key: reset, auth: { ...(await serverAuth(me.localpart)), session } })).status).toBe(
      200,
    );
    const keys = await call("POST", "/keys/query", { device_keys: { [me.userId]: [] } }, me.token);
    expect((keys.body.master_keys as Record<string, unknown>)[me.userId]).toMatchObject({ keys: reset.keys });
  });
});
