// What the API does to a member's Matrix account (apps/api adapters/chat-server createChatServer and domains/chat/lifecycle.ts
// createChatAccountLifecycle), black-box against Synapse from the root compose.yaml's `chat` profile, with
// SYNAPSE_URL: only the client API, the API's own server ticket and its erase ticket, no admin.
import { describe, expect, test } from "bun:test";
import { createChatServer, createTicketSigner, ERASE_KID } from "../../api/src/adapters/chat-server/index.ts";
import {
  type ChatAccount,
  type ChatAccountStore,
  ensureAccount,
  type Localpart,
  newLocalpart,
} from "../../api/src/domains/chat/account.ts";
import { createChatAccountLifecycle } from "../../api/src/domains/chat/lifecycle.ts";
import { createDeleteChatMedia } from "../../api/src/domains/chat/media.ts";
import type { Did } from "../../api/src/domains/identity/index.ts";
import { API_KEY, ERASE_KEY, matrix, serverSignIn, signIn } from "./ticket.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "")
  throw new Error("server-ops.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml, profile chat)");

const chatServer = createChatServer({
  origin: SYNAPSE,
  fetch,
  sign: createTicketSigner(API_KEY),
  signErase: createTicketSigner(ERASE_KEY, ERASE_KID),
});
const server = {
  ...chatServer,
  deleteMedia: createDeleteChatMedia(chatServer, {
    // These account fixtures upload nothing; a nonempty listing must not claim a bucket deletion succeeded.
    delete: () => Promise.reject(new Error("server-ops fixtures must not contain uploads")),
  }),
};
const whoami = async (token: string) => (await matrix(SYNAPSE, "GET", "/account/whoami", undefined, token)).status;
const masterKey = (userId: string) => {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32)))
    .toString("base64")
    .replace(/=+$/, "");
  return { user_id: userId, usage: ["master"], keys: { [`ed25519:${key}`]: key } };
};
const masterKeyOf = async (userId: string, token: string) => {
  const keys = await matrix(SYNAPSE, "POST", "/keys/query", { device_keys: { [userId]: [] } }, token);
  return (keys.body.master_keys as Record<string, { keys: object }> | undefined)?.[userId]?.keys;
};

/** One member's row, as the API's Postgres keeps it. */
function memoryStore(did: Did, localpart: string) {
  let row: ChatAccount = { localpart: localpart as Localpart, state: "ready" };
  const store: ChatAccountStore = {
    find: (asked) => Promise.resolve(asked === did ? row : null),
    draw: () => Promise.resolve(row),
    markReady: () => Promise.resolve(),
    close: (_did, state) => {
      if (row.state !== "deleted") row = { ...row, state };
      return Promise.resolve();
    },
    reopen: () => {
      if (row.state === "locked") row = { ...row, state: "ready" };
      return Promise.resolve();
    },
    readyLocalpart: () => Promise.resolve(null),
    readyOwner: () => Promise.resolve(null),
  };
  return store;
}
const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
/** The door's erase, a stand-in here: apps/chat-door tests the real one. */
const doorUp = () => Promise.resolve(true);

describe("making the user", () => {
  test("create makes the user and leaves no device; again is a no-op", async () => {
    const localpart = newLocalpart();
    expect(await server.create(localpart)).toBe(true);
    expect(await server.create(localpart)).toBe(true);
    const login = await serverSignIn(SYNAPSE, localpart, "CHECKCHECKCHECK1");
    expect(login.status).toBe(200);
    const token = String(login.body.access_token);
    const devices = await matrix(SYNAPSE, "GET", "/devices", undefined, token);
    expect((devices.body.devices as { device_id: string }[]).map((d) => d.device_id)).toEqual(["CHECKCHECKCHECK1"]);
    expect((await matrix(SYNAPSE, "POST", "/logout", {}, token)).status).toBe(200);
  });
});

describe("ending devices", () => {
  test("ending one device ends its every token, and only that device", async () => {
    const browser = await signIn(SYNAPSE);
    const other = await signIn(SYNAPSE, browser.localpart);
    expect(await server.endDevice(browser.localpart as Localpart, browser.deviceId)).toBe(true);
    expect(await whoami(browser.token)).toBe(401);
    expect(await whoami(other.token)).toBe(200);
    // Safe to repeat: the device is gone either way.
    expect(await server.endDevice(browser.localpart as Localpart, browser.deviceId)).toBe(true);
    const devices = await matrix(SYNAPSE, "GET", "/devices", undefined, other.token);
    expect((devices.body.devices as { device_id: string }[]).map((d) => d.device_id)).toEqual([other.deviceId]);
  });
});

describe("sign-in limits, at the production values", () => {
  test("junk logins for a member and a burst of box loads leave sign-in and Log out working", async () => {
    const localpart = newLocalpart();
    const junk = {
      type: "org.unset.door",
      identifier: { type: "m.id.user", user: localpart },
      envelope: "x",
      session: "login",
    };
    const refused = await Promise.all(Array.from({ length: 20 }, () => matrix(SYNAPSE, "POST", "/login", junk)));
    expect(refused.map((r) => r.status)).toEqual(Array.from({ length: 20 }, () => 403));
    // Twenty box loads of one member, each a sign-in of its own, then the API ends the last one.
    let last;
    for (let load = 0; load < 20; load++) last = await signIn(SYNAPSE, localpart);
    if (last === undefined) throw new Error("no sign-in");
    expect(await server.endDevice(localpart, last.deviceId)).toBe(true);
    expect(await whoami(last.token)).toBe(401);
  });
});

describe("lock and unlock", () => {
  test("lock refuses tickets and ends every device; the keys stay, and unlock signs in as before", async () => {
    const first = await signIn(SYNAPSE);
    const second = await signIn(SYNAPSE, first.localpart);
    const master = masterKey(first.userId);
    const uploaded = await matrix(SYNAPSE, "POST", "/keys/device_signing/upload", { master_key: master }, first.token);
    expect(uploaded.status).toBe(200);

    const store = memoryStore(DID, first.localpart);
    const life = createChatAccountLifecycle(store, server, doorUp, () => Promise.resolve());
    expect(await life.lock(DID)).toBe(true);
    expect(await ensureAccount(store, DID)).toEqual({ ok: false, reason: "closed" });
    expect([await whoami(first.token), await whoami(second.token)]).toEqual([401, 401]);

    await life.unlock(DID);
    expect(await ensureAccount(store, DID)).toEqual({ ok: true, localpart: first.localpart as Localpart });
    const back = await signIn(SYNAPSE, first.localpart);
    expect(await masterKeyOf(first.userId, back.token)).toEqual(master.keys);
  });
});

describe("erase", () => {
  test("deactivates and erases the Matrix user: its tokens die and it never signs in again", async () => {
    const localpart = newLocalpart();
    const me = await signIn(SYNAPSE, localpart);
    expect(await server.listMedia(localpart, "all")).toEqual([]);
    const store = memoryStore(DID, me.localpart);
    const life = createChatAccountLifecycle(store, server, doorUp, () => Promise.resolve());
    expect(await life.erase(DID)).toBe(true);
    expect(await whoami(me.token)).toBe(401);
    expect(await signIn(SYNAPSE, me.localpart).catch((error: unknown) => String(error))).toBe(
      "Error: login: 403 M_USER_DEACTIVATED",
    );
    // Safe to repeat.
    expect(await life.erase(DID)).toBe(true);
  });
});
