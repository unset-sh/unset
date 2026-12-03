// The ticket sign-in (unset_chat_policy/ticket_login.py), black-box against Synapse from the root compose.yaml's
// `chat` profile, with SYNAPSE_URL: what each login type and the server-login resource take and refuse, the device id,
// and which tickets pass user-interactive auth. Ending devices and deleting accounts are the API's adapter's
// (apps/api adapters/chat-server).
import { describe, expect, test } from "bun:test";
import {
  doorEnvelope,
  doorLogin,
  eraseAuth,
  eraseTicket,
  matrix,
  newDeviceId,
  newLocalpart,
  resetAuth,
  serverAuth,
  serverLoginToken,
  serverSignIn,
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
    expect((await serverLoginToken(SYNAPSE, await signInTicket(localpart))).status).toBe(403);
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
      "org.unset.erase",
      "org.unset.reset",
    ]);
    const password = {
      type: "m.login.password",
      identifier: { type: "m.id.user", user: newLocalpart() },
      password: "x",
    };
    expect((await login(password)).status).toBeGreaterThanOrEqual(400);
  });

  test("takes only the session `login`, which no UIA session can be", async () => {
    const localpart = newLocalpart();
    const { session: _session, ...bare } = await doorLogin(localpart, newDeviceId());
    expect((await login(bare)).status).toBe(400);
    for (const session of ["", "x".repeat(24), null]) {
      expect(outcome(await login({ ...(await doorLogin(localpart, newDeviceId())), session }))).toEqual(refused);
    }
  });
});

describe("the API's server ticket", () => {
  test("is no login type: /login refuses it", async () => {
    const localpart = newLocalpart();
    const answer = await login({ ...(await serverAuth(localpart)), device_id: newDeviceId() });
    expect(answer.status).toBe(400);
  });

  test("buys one login token at the server-login resource, once, and only for its own audience", async () => {
    const localpart = newLocalpart();
    const ticket = await serverTicket(localpart);
    const traded = await serverLoginToken(SYNAPSE, ticket);
    expect(traded.status).toBe(200);
    const deviceId = newDeviceId();
    const answer = await login({ type: "m.login.token", token: traded.body.login_token, device_id: deviceId });
    expect(answer.body).toMatchObject({ user_id: `@${localpart}:unset.test`, device_id: deviceId });
    // The login token is single-use, and so is the ticket.
    expect((await login({ type: "m.login.token", token: traded.body.login_token })).status).toBe(403);
    expect((await serverLoginToken(SYNAPSE, ticket)).status).toBe(403);
    expect((await serverLoginToken(SYNAPSE, await serverTicket(localpart, { aud: "chat-door" }))).status).toBe(403);
    expect((await serverLoginToken(SYNAPSE, await eraseTicket(localpart))).status).toBe(403);
    expect((await serverLoginToken(SYNAPSE, await serverTicket(localpart, { exp: now() + 600 }))).status).toBe(403);
  });
});

/** A cross-signing master key as a client uploads one; Synapse checks its form, not its signature. */
const masterKey = (userId: string) => {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
    .toString("base64")
    .replace(/=+$/, "");
  return { user_id: userId, usage: ["master"], keys: { [`ed25519:${key}`]: key } };
};

describe("user-interactive auth", () => {
  /** A member with an identity, and a cross-signing reset's UIA session. */
  const uploaded = async () => {
    const me = await signIn(SYNAPSE);
    const upload = (body: object) => call("POST", "/keys/device_signing/upload", body, me.token);
    // The first upload needs no user-interactive auth (MSC3967).
    expect((await upload({ master_key: masterKey(me.userId) })).status).toBe(200);
    const reset = masterKey(me.userId);
    const asked = await upload({ master_key: reset });
    expect(asked.status).toBe(401);
    const session = asked.body.session;
    const attempt = async (auth: object) => (await upload({ master_key: reset, auth: { ...auth, session } })).status;
    return { me, asked, session, attempt };
  };

  test("a cross-signing reset passes only a reset ticket: no server, erase, sign-in or door envelope", async () => {
    const { me, asked, session, attempt } = await uploaded();
    const flows = asked.body.flows as { stages: string[] }[];
    expect(flows.map((f) => f.stages.join()).sort()).toEqual(["org.unset.door", "org.unset.erase", "org.unset.reset"]);
    // The API's keys cannot pass it: the server ticket is no stage, and an erase ticket opens only deactivation.
    expect(await attempt(await serverAuth(me.localpart))).toBe(400);
    expect(await attempt(await eraseAuth(me.localpart, session))).toBe(401);
    // A door envelope passes no UIA, whatever session it names, nor with none (Synapse then makes one).
    const door = await doorLogin(me.localpart, newDeviceId());
    expect(await attempt(door)).toBe(401);
    const { session: _login, ...noSession } = door;
    expect(
      (
        await call(
          "POST",
          "/keys/device_signing/upload",
          { master_key: masterKey(me.userId), auth: { ...noSession, session: "" } },
          me.token,
        )
      ).status,
    ).toBe(401);
    // A reset stage needs a `reset` ticket of this member.
    expect(await attempt(await resetAuth(me.localpart, session, "passkey"))).toBe(401);
    expect(await attempt(await resetAuth(newLocalpart(), session))).toBe(401);
    expect(await attempt(await resetAuth(me.localpart, session))).toBe(200);
  });

  test("a reset ticket is refused once the member has a default secret storage key or a key backup", async () => {
    const withKey = await uploaded();
    const keyPath = `/user/${encodeURIComponent(withKey.me.userId)}/account_data/m.secret_storage.default_key`;
    expect((await call("PUT", keyPath, { key: "K" }, withKey.me.token)).status).toBe(200);
    expect(await withKey.attempt(await resetAuth(withKey.me.localpart, withKey.session))).toBe(401);

    const withBackup = await uploaded();
    const backup = { algorithm: "m.megolm_backup.v1.curve25519-aes-sha2", auth_data: { public_key: "a".repeat(43) } };
    expect((await call("POST", "/room_keys/version", backup, withBackup.me.token)).status).toBe(200);
    expect(await withBackup.attempt(await resetAuth(withBackup.me.localpart, withBackup.session))).toBe(401);
  });

  test("deactivation passes with an erase ticket for its own session, and with nothing of another's", async () => {
    const me = await signIn(SYNAPSE);
    const deactivate = (body: object) => call("POST", "/account/deactivate", body, me.token);
    const asked = await deactivate({ erase: true });
    expect(asked.status).toBe(401);
    const session = asked.body.session;
    // An erase ticket names the session it is for: one of another request's, even at /login, opens nothing.
    expect(
      (await call("POST", "/keys/device_signing/upload", { master_key: masterKey(me.userId) }, me.token)).status,
    ).toBe(200);
    const reset = await call("POST", "/keys/device_signing/upload", { master_key: masterKey(me.userId) }, me.token);
    expect(outcome(await login(await eraseAuth(me.localpart, reset.body.session)))).toEqual(refused);
    expect(outcome(await login(await eraseAuth(me.localpart, "no-such-session")))).toEqual(refused);
    expect((await deactivate({ erase: true, auth: await eraseAuth(newLocalpart(), session) })).status).toBe(401);
    const asServer = { type: "org.unset.erase", identifier: { type: "m.id.user", user: me.localpart }, session };
    expect(
      (await deactivate({ erase: true, auth: { ...asServer, ticket: await serverTicket(me.localpart) } })).status,
    ).toBe(401);
    // Neither a door envelope nor a reset ticket deactivates: only the erase ticket does.
    expect(
      (await deactivate({ erase: true, auth: { ...(await doorLogin(me.localpart, newDeviceId())), session } })).status,
    ).toBe(401);
    expect((await deactivate({ erase: true, auth: await resetAuth(me.localpart, session) })).status).toBe(401);
    expect((await deactivate({ erase: true, auth: await eraseAuth(me.localpart, session) })).status).toBe(200);
    expect((await call("GET", "/account/whoami", undefined, me.token)).status).toBe(401);
  });

  test("the API's server sign-in passes no user-interactive auth for its own device either", async () => {
    const localpart = newLocalpart();
    const answer = await serverSignIn(SYNAPSE, localpart);
    const token = String(answer.body.access_token);
    const asked = await call("POST", "/account/deactivate", { erase: true }, token);
    const auth = { ...(await serverAuth(localpart)), session: asked.body.session };
    expect((await call("POST", "/account/deactivate", { erase: true, auth }, token)).status).toBe(400);
  });
});
