// The ticket sign-in (unset_chat_policy/ticket_login.py), black-box against Synapse from the root compose.yaml's
// `chat` profile, with SYNAPSE_URL: what each login type and the server-login resource take and refuse, the device id,
// and which tickets pass user-interactive auth. Ending devices and deleting accounts are the API's adapter's
// (apps/api adapters/chat-server).
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { DOOR_ROLE, signEnvelope, signingKey } from "../../../packages/chat-envelope/src/index.ts";
import {
  API_KEY,
  DOOR_KEY,
  DOOR_NEXT_KEY,
  ERASE_KEY,
  archiveEnvelope,
  archiveVault,
  doorEnvelope,
  doorLogin,
  eraseAuth,
  eraseTicket,
  forceResetAuth,
  forceResetTicket,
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

  test("the door's next key signs in beside its current one, and a key Synapse does not hold is refused", async () => {
    const localpart = newLocalpart();
    const next = await doorLogin(
      localpart,
      newDeviceId(),
      await doorEnvelope(await signInTicket(localpart), {}, DOOR_NEXT_KEY),
    );
    expect((await login(next)).status).toBe(200);
    const { privateKey } = generateKeyPairSync("ed25519");
    const unknown = await signingKey(DOOR_ROLE, privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    const other = await doorLogin(
      localpart,
      newDeviceId(),
      await doorEnvelope(await signInTicket(localpart), {}, unknown),
    );
    expect(outcome(await login(other))).toEqual(refused);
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
    // A reset ticket passes only the cross-signing reset's stage, never a sign-in.
    expect(await attempt(await signInTicket(localpart, { gate: "reset" }))).toEqual(refused);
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
      "org.unset.force_reset",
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
    expect(flows.map((f) => f.stages.join()).sort()).toEqual([
      "org.unset.door",
      "org.unset.erase",
      "org.unset.force_reset",
      "org.unset.reset",
    ]);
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
    // Nor does another member's live deactivation: the session must be one this ticket's user started.
    const other = await signIn(SYNAPSE);
    const theirs = (await call("POST", "/account/deactivate", { erase: true }, other.token)).body.session;
    expect(outcome(await login({ ...(await eraseAuth(me.localpart, theirs)), device_id: newDeviceId() }))).toEqual(
      refused,
    );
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

  test("a lost-everything reset passes even with a vault, once, and keeps the old backup", async () => {
    const { me, session, attempt } = await uploaded();
    const token = me.token;
    // A vault and a backup with a room key in it: what a member who lost their key leaves behind.
    const keyPath = `/user/${encodeURIComponent(me.userId)}/account_data/m.secret_storage.default_key`;
    expect((await call("PUT", keyPath, { key: "K" }, token)).status).toBe(200);
    const backup = { algorithm: "m.megolm_backup.v1.curve25519-aes-sha2", auth_data: { public_key: "a".repeat(43) } };
    const made = await call("POST", "/room_keys/version", backup, token);
    expect(made.status).toBe(200);
    const version = String(made.body.version);
    const sessionData = { ephemeral: "e", ciphertext: "c", mac: "m" };
    const roomKey = { first_message_index: 0, forwarded_count: 0, is_verified: false, session_data: sessionData };
    const keysPath = `/room_keys/keys/${encodeURIComponent("!room:unset.test")}/s1?version=${version}`;
    expect((await call("PUT", keysPath, roomKey, token)).status).toBe(200);

    const forced = async (ticket: string, envelope?: string) =>
      attempt(await forceResetAuth(me.localpart, session, ticket, envelope));
    // The API's ticket alone, outside the door's envelope, or in an envelope another key signed: refused, so a
    // compromised API cannot replace an identity on its own.
    const bare = await forceResetTicket(me.localpart);
    expect(
      await attempt({
        type: "org.unset.force_reset",
        identifier: { type: "m.id.user", user: me.localpart },
        ticket: bare,
      }),
    ).toBe(400);
    const jti = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
    const forged = await signEnvelope(API_KEY.key, DOOR_KEY.kid, {
      aud: "chat-server",
      jti,
      exp: now() + 60,
      ticket: bare,
    });
    expect(await forced(bare, forged)).toBe(401);
    // A sign-in ticket inside the door's envelope is no force reset either.
    expect(await forced(bare, await doorEnvelope(await signInTicket(me.localpart, { gate: "reset" })))).toBe(401);
    // Another member's ticket, the erase key's deletion ticket, or a field more than the form: refused.
    expect(await forced(await forceResetTicket(newLocalpart()))).toBe(401);
    expect(await forced(await eraseTicket(me.localpart))).toBe(401);
    expect(await forced(await forceResetTicket(me.localpart, { requested_at: String(now() - 3600) }))).toBe(401);
    // The same body under the API's ticket key: as its own kid, and passed off as the erase key's.
    const body = {
      aud: "chat-server",
      jti: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
      exp: now() + 60,
      localpart: me.localpart,
      cmd: "force_reset",
    };
    expect(await forced(await signEnvelope(API_KEY.key, API_KEY.kid, body))).toBe(401);
    expect(await forced(await signEnvelope(API_KEY.key, ERASE_KEY.kid, body))).toBe(401);

    const ticket = await forceResetTicket(me.localpart);
    expect(await forced(ticket)).toBe(200);
    // Used once: the same ticket for the next reset's session is refused.
    const again = await call("POST", "/keys/device_signing/upload", { master_key: masterKey(me.userId) }, token);
    expect(again.status).toBe(401);
    const replay = {
      master_key: masterKey(me.userId),
      auth: await forceResetAuth(me.localpart, again.body.session, ticket),
    };
    expect((await call("POST", "/keys/device_signing/upload", replay, token)).status).toBe(401);

    // Nothing was deleted: the old backup version and its key still answer, and the vault key is still there.
    expect((await call("GET", `/room_keys/version/${version}`, undefined, token)).status).toBe(200);
    const kept = await call("GET", `/room_keys/keys?version=${version}`, undefined, token);
    expect(kept.status).toBe(200);
    expect(Object.keys(kept.body.rooms ?? {})).toEqual(["!room:unset.test"]);
    expect((await call("GET", keyPath, undefined, token)).body).toEqual({ key: "K" });
  });

  test("a force_reset ticket opens no deactivation, and an erase ticket no reset", async () => {
    const me = await signIn(SYNAPSE);
    const asked = await call("POST", "/account/deactivate", { erase: true }, me.token);
    expect(asked.status).toBe(401);
    const ticket = await forceResetTicket(me.localpart);
    const auth = await forceResetAuth(me.localpart, asked.body.session, ticket);
    expect((await call("POST", "/account/deactivate", { erase: true, auth }, me.token)).status).toBe(401);
    // And a force_reset ticket is no sign-in either, whatever session it names.
    expect(
      outcome(await login(await forceResetAuth(me.localpart, "no-such-session", await forceResetTicket(me.localpart)))),
    ).toEqual(refused);
    expect((await call("GET", "/account/whoami", undefined, me.token)).status).toBe(200);
  });

  test("a reset or force_reset ticket opens no other member's reset session", async () => {
    const mine = await uploaded();
    const theirs = await uploaded();
    const force = async (localpart: string, session: unknown) =>
      forceResetAuth(localpart, session, await forceResetTicket(localpart));
    // My tickets, sent with their request for their session.
    expect(await theirs.attempt(await resetAuth(mine.me.localpart, theirs.session))).toBe(401);
    expect(await theirs.attempt(await force(mine.me.localpart, theirs.session))).toBe(401);
    // My tickets naming their session, sent with my own request.
    const upload = (auth: object) =>
      call("POST", "/keys/device_signing/upload", { master_key: masterKey(mine.me.userId), auth }, mine.me.token);
    expect((await upload(await resetAuth(mine.me.localpart, theirs.session))).status).toBe(401);
    expect((await upload(await force(mine.me.localpart, theirs.session))).status).toBe(401);
    // Nor at /login.
    for (const auth of [
      await resetAuth(mine.me.localpart, theirs.session),
      await force(mine.me.localpart, theirs.session),
    ])
      expect(outcome(await login({ ...auth, device_id: newDeviceId() }))).toEqual(refused);
    // Each session still passes with its own member's ticket.
    expect(await theirs.attempt(await resetAuth(theirs.me.localpart, theirs.session))).toBe(200);
    expect(await mine.attempt(await force(mine.me.localpart, mine.session))).toBe(200);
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

describe("the vault archive", () => {
  const ARCHIVE = "sh.unset.chat.archived_vaults";
  const dataPath = (userId: string, type: string) =>
    `/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(type)}`;
  const archived = async (me: { userId: string; token: string }) =>
    ((await call("GET", dataPath(me.userId, ARCHIVE), undefined, me.token)).body.vaults ?? []) as Record<
      string,
      unknown
    >[];
  /** A vault under key `K`, with three of its four secrets, and a backup version. */
  const vault = async () => {
    const me = await signIn(SYNAPSE);
    const put = (type: string, content: object) => call("PUT", dataPath(me.userId, type), content, me.token);
    const key = { algorithm: "m.secret_storage.v1.aes-hmac-sha2", iv: "i", mac: "m" };
    expect((await put("m.secret_storage.key.K", key)).status).toBe(200);
    for (const name of ["m.cross_signing.master", "m.cross_signing.self_signing", "m.cross_signing.user_signing"])
      expect((await put(name, { encrypted: { K: { iv: "i", ciphertext: name, mac: "m" } } })).status).toBe(200);
    expect((await put("m.secret_storage.default_key", { key: "K" })).status).toBe(200);
    const backup = { algorithm: "m.megolm_backup.v1.curve25519-aes-sha2", auth_data: { public_key: "a".repeat(43) } };
    const version = String((await call("POST", "/room_keys/version", backup, me.token)).body.version);
    return { me, put, key, version };
  };

  test("the door's envelope appends the current vault, once, read by the module itself", async () => {
    const { me, key, version } = await vault();
    const envelope = await archiveEnvelope(me.localpart);
    expect((await archiveVault(SYNAPSE, envelope)).status).toBe(200);
    const entry = {
      key_id: "K",
      key,
      secrets: {
        "m.cross_signing.master": { encrypted: { K: { iv: "i", ciphertext: "m.cross_signing.master", mac: "m" } } },
        "m.cross_signing.self_signing": {
          encrypted: { K: { iv: "i", ciphertext: "m.cross_signing.self_signing", mac: "m" } },
        },
        "m.cross_signing.user_signing": {
          encrypted: { K: { iv: "i", ciphertext: "m.cross_signing.user_signing", mac: "m" } },
        },
        "m.megolm_backup.v1": null,
      },
      backup_version: version,
    };
    expect(await archived(me)).toEqual([entry]);
    // Used once; a second envelope for the same vault adds nothing.
    expect((await archiveVault(SYNAPSE, envelope)).status).toBe(403);
    expect((await archiveVault(SYNAPSE, await archiveEnvelope(me.localpart))).status).toBe(200);
    expect(await archived(me)).toEqual([entry]);
  });

  test("an entry planted under the current key id does not stand in for the real one, and stays", async () => {
    const { me, put } = await vault();
    const planted = { key_id: "K", key: {}, secrets: {}, backup_version: null };
    expect((await put(ARCHIVE, { vaults: [planted] })).status).toBe(200);
    expect((await archiveVault(SYNAPSE, await archiveEnvelope(me.localpart))).status).toBe(200);
    const vaults = await archived(me);
    expect(vaults).toHaveLength(2);
    expect(vaults[0]).toEqual(planted);
    expect(vaults[1]).toMatchObject({ key_id: "K", key: { iv: "i" } });
  });

  test("no vault archives nothing; a default key without its description is refused", async () => {
    const me = await signIn(SYNAPSE);
    expect((await archiveVault(SYNAPSE, await archiveEnvelope(me.localpart))).status).toBe(200);
    expect(await archived(me)).toEqual([]);
    const put = (type: string, content: object) => call("PUT", dataPath(me.userId, type), content, me.token);
    expect((await put("m.secret_storage.default_key", { key: "GONE" })).status).toBe(200);
    expect((await archiveVault(SYNAPSE, await archiveEnvelope(me.localpart))).status).toBe(409);
    expect(await archived(me)).toEqual([]);
  });

  test("only the door's archive_vault envelope: no API key, no other form, no browser token", async () => {
    const { me } = await vault();
    const jti = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
    const body = { aud: "chat-server", exp: now() + 60, localpart: me.localpart, cmd: "archive_vault" };
    for (const envelope of [
      await signEnvelope(API_KEY.key, API_KEY.kid, { ...body, jti: jti() }),
      await signEnvelope(API_KEY.key, DOOR_KEY.kid, { ...body, jti: jti() }),
      await archiveEnvelope(me.localpart, { cmd: "force_reset" }),
      await archiveEnvelope(me.localpart, { extra: "x" }),
      await doorEnvelope(await signInTicket(me.localpart)),
    ])
      expect((await archiveVault(SYNAPSE, envelope)).status).toBe(403);
    const asBrowser = await fetch(`${SYNAPSE}/_synapse/client/unset/archive-vault`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${me.token}` },
      body: JSON.stringify({}),
    });
    expect(asBrowser.status).toBe(403);
    expect(await archived(me)).toEqual([]);
  });
});
