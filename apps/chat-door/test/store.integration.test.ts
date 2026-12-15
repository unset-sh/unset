// The door's store (src/store.ts) against real Postgres, as role `door`: a redeemed browser's row holds its lock key
// sealed to the row, Log out deletes it with its claim and pushkey, the jti and the setup claim hold under a race, and
// `door` reaches nothing outside its schema.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { signEnvelope } from "@unset-sh/chat-envelope";
import { createSealer, type Keyring, parseKeyring, sealContext } from "@unset-sh/seal";
import { createCountDoor } from "../src/count.ts";
import { createLogger, createDoor, BROWSER_COOKIE, STATE_COOKIE } from "../src/routes.ts";
import { pushKeyHash } from "../src/domain/push.ts";
import { createStore } from "../src/store.ts";
import { softPasskey } from "./authenticator.ts";
import { startDoorDatabase } from "./postgres.ts";

let db: Awaited<ReturnType<typeof startDoorDatabase>>;
beforeAll(async () => {
  db = await startDoorDatabase();
});
afterAll(() => db.stop());
beforeEach(async () => {
  const tables = await db.asSuperuser(`SELECT tablename FROM pg_tables WHERE schemaname = 'door'`);
  await db.asSuperuser(`TRUNCATE ${tables.map(({ tablename }) => `door.${tablename}`).join(", ")} CASCADE`);
  ended.length = 0;
});

const ORIGIN = "https://unset.cc";
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const LOCAL = "a".repeat(24);
const STATE = "S".repeat(43);
const keyring = parseKeyring(
  JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }),
) as Keyring;
const api = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
const ended: string[] = [];
const chat = {
  logIn: () => Promise.resolve({ token: "t", expiresAt: "x" }),
  logOut: () => Promise.resolve(),
  endDevice: (row: { deviceId: string }) => Promise.resolve(Boolean(ended.push(row.deviceId))),
  envelope: () => Promise.resolve("envelope"),
  archive: () => Promise.resolve("archived" as const),
  vaultless: () => Promise.resolve(true),
};

function door() {
  const store = createStore(db.pool, createSealer(keyring));
  const app = createDoor({
    origin: ORIGIN,
    webOrigin: "https://unset.sh",
    serverName: "unset.cc",
    notifyUrl: "http://10.250.38.19:8090/_matrix/push/v1/notify",
    page: { html: "", files: new Map() },
    hsts: "max-age=86400; includeSubDomains",
    apiKeys: new Map([["api", api.publicKey]]),
    ...store,
    chat,
    lookups: {
      contact: () => Promise.resolve(null),
      name: () => Promise.resolve(null),
      endDevice: () => Promise.resolve(false),
      passkeys: () => Promise.resolve(true),
      setup: () => Promise.resolve(true),
      deleteMedia: () => Promise.resolve("unavailable"),
      block: () => Promise.resolve("unavailable"),
      report: () => Promise.resolve("unavailable"),
      spaceCopyStatus: () => Promise.resolve(null),
      saveSpaceCopy: () => Promise.resolve(false),
      readSpaceCopy: () => Promise.resolve("unavailable"),
      verifyPasskey: () => Promise.resolve(null),
    },
    rp: { origin: ORIGIN, rpId: new URL(ORIGIN).hostname },
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
    now: () => new Date(),
    log: createLogger({ service: "chat-door", commit: "0".repeat(40), env: "test", write: () => undefined }),
  });
  return { app, store };
}

const post = (app: ReturnType<typeof door>["app"], path: string, body: unknown, cookie: string) =>
  app.handle(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
      body: JSON.stringify(body),
    }),
  );
const redeem = async (app: ReturnType<typeof door>["app"], browser?: string) => {
  const ticket = await signEnvelope(api.privateKey, "api", {
    aud: "chat-door",
    jti: crypto.randomUUID().replaceAll("-", ""),
    exp: Math.floor(Date.now() / 1000) + 60,
    did: DID,
    localpart: LOCAL,
    sessionRef: "R".repeat(43),
    state: STATE,
    gate: "passkey",
  });
  const cookie = `${STATE_COOKIE}=${STATE}${browser ? `; ${BROWSER_COOKIE}=${browser}` : ""}`;
  const response = await post(app, "/sign-in/redeem", { ticket }, cookie);
  const set = response.headers.getSetCookie().find((c) => c.startsWith(`${BROWSER_COOKIE}=`)) ?? "";
  return {
    status: response.status,
    body: (await response.json()) as Record<string, string>,
    ticket,
    browser: `${BROWSER_COOKIE}=${set.split(";")[0]?.slice(BROWSER_COOKIE.length + 1)}`,
  };
};

describe("the door's store", () => {
  test("redeem binds a new browser row whose lock key is sealed to it, and a replayed ticket is refused", async () => {
    const { app } = door();
    const first = await redeem(app);
    expect(first.status).toBe(200);
    const [row = {}] = await db.asSuperuser(`SELECT id, lock_key, device_id FROM door.browser`);
    expect(row.device_id).toBe(first.body.deviceId);
    const sealed = row.lock_key ?? "";
    expect(sealed).toMatch(/^s1\.k1\./);
    expect(sealed).not.toContain(String(first.body.lockKey));
    const opened = createSealer(keyring).unseal(sealed, sealContext("door.browser.lock_key", String(row.id)));
    expect(Buffer.from(opened).toString("base64url")).toBe(String(first.body.lockKey));
    const replay = await post(app, "/sign-in/redeem", { ticket: first.ticket }, `${STATE_COOKIE}=${STATE}`);
    expect(replay.status).toBe(401);
  });

  test("log-out ends the device and deletes the row, its lock key, claim and pushkey", async () => {
    const { app } = door();
    const signed = await redeem(app);
    const deviceId = signed.body.deviceId;
    expect((await post(app, "/setup/claim", { deviceId }, signed.browser)).status).toBe(200);
    expect((await post(app, "/push/key", { deviceId }, signed.browser)).status).toBe(200);
    const [{ id } = {}] = await db.asSuperuser(`SELECT id FROM door.browser WHERE device_id = '${deviceId}'`);
    expect(await (await post(app, "/log-out", { deviceId }, signed.browser)).json()).toEqual({ signedOut: true });
    expect(ended).toContain(String(deviceId));
    for (const table of ["browser WHERE id", "chat_setup WHERE browser_id", "push WHERE browser_id"]) {
      expect(await db.asSuperuser(`SELECT 1 FROM door.${table} = '${id ?? ""}'`)).toHaveLength(0);
    }
  });

  test("end_sessions from unset.sh ends and deletes every row its session signed in, once", async () => {
    const { app, store } = door();
    await redeem(app);
    await redeem(app);
    const sessions = (
      await db.asSuperuser(`SELECT device_id FROM door.browser WHERE session_ref = '${"R".repeat(43)}'`)
    ).map((row) => row.device_id);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    const count = createCountDoor({
      keys: store.pushKeys,
      apiKeys: new Map([["api", api.publicKey]]),
      browsers: store.browsers,
      passkeys: store.passkeys,
      chat,
      now: () => new Date(),
      log: createLogger({ service: "chat-door", commit: "0".repeat(40), env: "test", write: () => undefined }),
    });
    const envelope = await signEnvelope(api.privateKey, "api", {
      aud: "chat-door",
      jti: crypto.randomUUID().replaceAll("-", ""),
      exp: Math.floor(Date.now() / 1000) + 60,
      cmd: "end_sessions",
      sessionRef: "R".repeat(43),
    });
    const end = () =>
      count.handle(
        new Request("http://10.250.38.19:8090/sessions/end", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ envelope }),
        }),
      );
    expect((await end()).status).toBe(200);
    for (const device of sessions) expect(ended).toContain(String(device));
    expect(await db.asSuperuser(`SELECT 1 FROM door.browser WHERE session_ref = '${"R".repeat(43)}'`)).toHaveLength(0);
    expect((await end()).status).toBe(401);
  });

  test("erase from unset.sh deletes every row the door keeps for the member, as role door", async () => {
    const { app, store } = door();
    const signed = await redeem(app);
    const deviceId = signed.body.deviceId;
    expect((await post(app, "/setup/claim", { deviceId }, signed.browser)).status).toBe(200);
    expect((await post(app, "/push/key", { deviceId }, signed.browser)).status).toBe(200);
    await store.passkeys.add({
      credentialId: "ZXJhc2UtbWUtcGFzc2tleQ",
      localpart: LOCAL,
      rp: "door",
      publicKey: new Uint8Array(32),
      signCount: 0,
      wrappedKey: new Uint8Array(60),
    });
    const count = createCountDoor({
      keys: store.pushKeys,
      apiKeys: new Map([["api", api.publicKey]]),
      browsers: store.browsers,
      passkeys: store.passkeys,
      chat,
      now: () => new Date(),
      log: createLogger({ service: "chat-door", commit: "0".repeat(40), env: "test", write: () => undefined }),
    });
    const envelope = await signEnvelope(api.privateKey, "api", {
      aud: "chat-door",
      jti: crypto.randomUUID().replaceAll("-", ""),
      exp: Math.floor(Date.now() / 1000) + 60,
      cmd: "erase",
      localpart: LOCAL,
    });
    const answer = await count.handle(
      new Request("http://10.250.38.19:8090/accounts/erase", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ envelope }),
      }),
    );
    expect(answer.status).toBe(200);
    for (const table of ["browser", "chat_setup", "passkey"]) {
      expect(await db.asSuperuser(`SELECT 1 FROM door.${table} WHERE localpart = '${LOCAL}'`)).toHaveLength(0);
    }
    expect(await db.asSuperuser(`SELECT 1 FROM door.push`)).toHaveLength(0);
  });

  test("two browsers of one account: the second's claim is a conflict while the first holds it, until it takes over", async () => {
    const { app } = door();
    const one = await redeem(app);
    const two = await redeem(app);
    expect((await post(app, "/setup/claim", { deviceId: one.body.deviceId }, one.browser)).status).toBe(200);
    expect((await post(app, "/setup/claim", { deviceId: two.body.deviceId }, two.browser)).status).toBe(409);
    // "Set up here instead": the second takes it over, and the first, claiming again before its vault, is refused.
    const takeOver = { deviceId: two.body.deviceId, takeOver: true };
    expect((await post(app, "/setup/claim", takeOver, two.browser)).status).toBe(200);
    expect((await post(app, "/setup/claim", { deviceId: one.body.deviceId }, one.browser)).status).toBe(409);
  });

  test("a pushed count is the member's; an unknown pushkey is rejected", async () => {
    const { app, store } = door();
    const signed = await redeem(app);
    const { pushkey } = (await (
      await post(app, "/push/key", { deviceId: signed.body.deviceId }, signed.browser)
    ).json()) as {
      pushkey: string;
    };
    expect(await store.pushKeys.record(pushKeyHash(pushkey), 5)).toBe(true);
    expect(await store.pushKeys.record(pushKeyHash("U".repeat(43)), 5)).toBe(false);
    expect(await store.pushKeys.latest(DID)).toBe(5);
  });

  test("a passkey is kept with its wrapped key from the sign-in's challenge, once; its counter only moves forward", async () => {
    const { app, store } = door();
    const signed = await redeem(app);
    const key = softPasskey(new TextEncoder().encode(LOCAL));
    const page = { origin: ORIGIN, rpId: "unset.cc" };
    const made = key.create(page, signed.body.passkeyChallenge ?? "", new Uint8Array(32));
    const wrappedKey = Buffer.alloc(60, 1).toString("base64url");
    const body = { deviceId: signed.body.deviceId, response: made.response, wrappedKey };
    expect((await post(app, "/passkeys", body, signed.browser)).status).toBe(200);
    // The challenge was taken: a second registration with it is refused.
    expect((await post(app, "/passkeys", body, signed.browser)).status).toBe(403);
    expect(await store.passkeys.find(key.id)).toMatchObject({ localpart: LOCAL, signCount: 0 });
    expect(Buffer.from((await store.passkeys.find(key.id))?.wrappedKey ?? []).toString("base64url")).toBe(wrappedKey);
    expect(await store.passkeys.list(LOCAL)).toMatchObject([{ id: key.id, lastUsedAt: null, unlocks: true }]);
    expect(await store.passkeys.count(key.id, 0, 3)).toBe(true);
    expect(await store.passkeys.count(key.id, 0, 4)).toBe(false);
    // A sign-in it opened is its last use, for the member's Security settings.
    expect((await store.passkeys.list(LOCAL))[0]?.lastUsedAt).toMatch(/^\d{4}-/);
    expect(await store.passkeys.forgetOne("b".repeat(24), key.id)).toBeNull();
    // A sign-in's challenge runs out: one drawn for no time is not taken.
    const [row] = await db.asSuperuser(`SELECT id FROM door.browser WHERE device_id = '${signed.body.deviceId}'`);
    const browserRow = { id: String(row?.id) } as Parameters<typeof store.passkeys.take>[0];
    await store.passkeys.offer(browserRow, new Uint8Array(32), 0);
    expect(await store.passkeys.held(browserRow)).toBe(false);
    expect(await store.passkeys.take(browserRow)).toBeNull();
    // Forget needs a live challenge too, and leaves it for the registration that follows.
    expect((await post(app, "/passkeys/forget", { deviceId: signed.body.deviceId }, signed.browser)).status).toBe(403);
    await store.passkeys.offer(browserRow, new Uint8Array(32), 900);
    expect((await post(app, "/passkeys/forget", { deviceId: signed.body.deviceId }, signed.browser)).status).toBe(200);
    expect(await store.passkeys.held(browserRow)).toBe(true);
    expect(await store.passkeys.find(key.id)).toBeNull();
    expect(await store.passkeys.list(LOCAL)).toEqual([]);
  });

  test("one passkey goes from Security settings, as role door; the count of those left comes back", async () => {
    const { store } = door();
    const passkey = {
      localpart: LOCAL,
      rp: "door" as const,
      publicKey: new Uint8Array(32),
      signCount: 0,
      wrappedKey: null,
    };
    await store.passkeys.add({ ...passkey, credentialId: "a".repeat(20) });
    await store.passkeys.add({ ...passkey, credentialId: "b".repeat(20) });
    expect(await store.passkeys.forgetOne(LOCAL, "a".repeat(20))).toBe(1);
    expect(await store.passkeys.forgetOne(LOCAL, "a".repeat(20))).toBeNull();
    expect(await store.passkeys.forgetOne(LOCAL, "b".repeat(20))).toBe(0);
  });

  test("a reset retires a member's passkeys with wrapped keys, as role door; each copy goes with history or erasure", async () => {
    const { store } = door();
    const MEMBER = "c".repeat(24);
    const passkey = { localpart: MEMBER, rp: "door" as const, publicKey: new Uint8Array(32), signCount: 2 };
    const id = "r".repeat(20);
    await store.passkeys.add({ ...passkey, credentialId: id, wrappedKey: new Uint8Array(40).fill(1) });
    await store.passkeys.add({ ...passkey, credentialId: "n".repeat(20), wrappedKey: null });
    await store.passkeys.forget(MEMBER);
    await store.passkeys.add({ ...passkey, credentialId: id, signCount: 5, wrappedKey: new Uint8Array(40).fill(2) });
    await store.passkeys.forget(MEMBER);
    expect(await store.passkeys.list(MEMBER)).toEqual([]);
    expect(await store.passkeys.retired(MEMBER)).toEqual([{ credentialId: id, rp: "door" }]);
    const found = await store.passkeys.findRetired(MEMBER, id);
    expect(found?.signCount).toBe(5);
    expect(found?.wrappedKeys.map((key) => key[0])).toEqual([2, 1]);
    expect(await store.passkeys.findRetired("b".repeat(24), id)).toBeNull();
    expect(await store.passkeys.countRetired(MEMBER, id, 4, 9)).toBe(false);
    expect(await store.passkeys.countRetired(MEMBER, id, 5, 9)).toBe(true);
    expect((await store.passkeys.findRetired(MEMBER, id))?.signCount).toBe(9);
    // Keeping it again replaces only its active copy.
    await store.passkeys.add({ ...passkey, credentialId: id, wrappedKey: new Uint8Array(40).fill(3) });
    expect(await store.passkeys.replaceable(MEMBER, id)).toBe(true);
    expect(await store.passkeys.replaceable(MEMBER, id)).toBe(false);
    expect((await store.passkeys.findRetired(MEMBER, id))?.wrappedKeys).toHaveLength(2);
    // Removing that passkey in Security settings takes its retired copies too.
    expect(await store.passkeys.forgetOne(MEMBER, id)).toBe(0);
    expect(await store.passkeys.retired(MEMBER)).toEqual([]);
    await store.passkeys.add({ ...passkey, credentialId: id, wrappedKey: new Uint8Array(40) });
    await store.passkeys.forget(MEMBER);
    await store.passkeys.forgetRetired(MEMBER);
    expect(await store.passkeys.retired(MEMBER)).toEqual([]);
    await store.passkeys.add({ ...passkey, credentialId: id, wrappedKey: new Uint8Array(40) });
    await store.passkeys.forget(MEMBER);
    await store.browsers.erase(MEMBER);
    expect(await store.passkeys.retired(MEMBER)).toEqual([]);
  });

  test("a retired challenge is the browser's own, taken once, and runs out", async () => {
    const { app, store } = door();
    const signed = await redeem(app);
    const [row] = await db.asSuperuser(`SELECT id FROM door.browser WHERE device_id = '${signed.body.deviceId}'`);
    const browserRow = { id: String(row?.id) } as Parameters<typeof store.passkeys.takeRetired>[0];
    await store.passkeys.offerRetired(browserRow, new Uint8Array(32).fill(3), 300);
    expect(await store.passkeys.takeRetired(browserRow)).toEqual(new Uint8Array(32).fill(3));
    expect(await store.passkeys.takeRetired(browserRow)).toBeNull();
    await store.passkeys.offerRetired(browserRow, new Uint8Array(32), 0);
    expect(await store.passkeys.takeRetired(browserRow)).toBeNull();
  });

  test("an unset.sh passkey is kept without a key; the member's PRF salt is kept sealed, once", async () => {
    const { store } = door();
    const web = {
      credentialId: "w".repeat(20),
      localpart: LOCAL,
      rp: "web" as const,
      publicKey: null,
      signCount: 0,
    };
    await store.passkeys.add({ ...web, wrappedKey: new Uint8Array(40) });
    expect(await store.passkeys.find(web.credentialId)).toMatchObject({
      rp: "web",
      publicKey: null,
    });
    const salt = await store.passkeys.salt(LOCAL, new Uint8Array(32).fill(1));
    expect(await store.passkeys.salt(LOCAL, new Uint8Array(32).fill(2))).toEqual(salt);
    const [row] = (await db.pool`SELECT salt FROM door.prf_salt WHERE localpart = ${LOCAL}`) as {
      salt: string;
    }[];
    expect(row?.salt).not.toContain(Buffer.from(salt).toString("base64"));
  });

  test("door cannot read the API's tables or rewrite whose row it is", async () => {
    const refused = (query: Promise<unknown>) =>
      query.then(
        () => "ran",
        () => "refused",
      );
    expect(await refused(db.pool`SELECT 1 FROM app.chat_account`)).toBe("refused");
    expect(await refused(db.pool`UPDATE door.browser SET did = ${DID}`)).toBe("refused");
    expect(await refused(db.pool`UPDATE door.browser SET device_id = device_id`)).toBe("refused");
    expect(await refused(db.pool`UPDATE door.passkey SET wrapped_key = wrapped_key`)).toBe("refused");
    expect(await refused(db.pool`UPDATE door.passkey SET localpart = localpart`)).toBe("refused");
  });
});
