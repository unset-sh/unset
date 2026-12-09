// Two members chatting end to end, headless: the page's own matrix/ adapter (openChat, the conversations) on
// matrix-js-sdk's real Rust crypto, against Synapse from the root compose.yaml's `chat` profile. Each browser signs in
// as the door signs it in, with the API's ticket inside the door's envelope (apps/chat-server-policy/test/ticket.ts);
// the door is otherwise a stand-in that always lets setup go ahead. Needs SYNAPSE_URL (deploy/services/synapse/
// README.md, "Run it"); it fails, not skips, without it. Tests 8 and 9 play a compromised homeserver through `docker
// exec` into its database container (SYNAPSE_DB_CONTAINER, the root compose's by default). Not part of `bun run check`.
//
// The one change to the page's code: the Rust crypto store is in memory, since Bun has no IndexedDB
// (initRustCrypto's own `useIndexedDB: false`). Every other call is the code the page ships.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createChatServer, createTicketSigner } from "../../api/src/adapters/chat-server/index.ts";
import type { Localpart } from "../../api/src/domains/chat/account.ts";
import {
  API_KEY,
  doorArchive,
  matrix,
  newLocalpart,
  resetAuth,
  signIn as ticketSignIn,
} from "../../chat-server-policy/test/ticket.ts";
import type { ChatSession, ChatState } from "../src/core/chat.ts";
import {
  type ChatReport,
  type ConversationId,
  type Conversations,
  type ConversationView,
  INTRO_MAX,
} from "../src/core/conversations.ts";
import type { CryptoCallbacks } from "matrix-js-sdk/lib/crypto-api/index.js";
import { EventStatus, Method } from "matrix-js-sdk/lib/matrix.js";
import { type Chat, chatClient, openChat } from "../src/matrix/client.ts";
import { ARCHIVE_TYPE } from "../src/matrix/recovery.ts";
import { refusedCalls, watchMatrix } from "./matrix-calls.ts";

const env = (key: string) => {
  const value = process.env[key];
  if (value === undefined || value === "") throw new Error(`${key} is required: see deploy/services/synapse/README.md`);
  return value;
};
const SYNAPSE = env("SYNAPSE_URL");
/** The root compose server_name. */
const SERVER = process.env.SERVER_NAME ?? "unset.test";
const ROUNDS = 20;
const STEP_MS = 30_000;

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request and room key at these levels.
console.debug = console.info = () => undefined;

type Client = ReturnType<typeof chatClient>;
type Member = { readonly localpart: string; readonly userId: string };
type Device = {
  readonly id: string;
  readonly token: string;
  readonly client: Client;
  readonly chat: Chat;
  readonly state: () => ChatState;
};

const random = (alphabet: string, length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => alphabet[byte % alphabet.length]).join("");

/** Polls `read` until it gives a value, or fails with `what` and the last thing seen. */
async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

/** Every to-device Olm message each signed-in device sent, as "<user>|<device>" targets, read off the wire. */
const olmSentBy = new Map<string, Set<string>>();
/** While set, this token's key backup uploads wait until `open` resolves. */
let heldBackup: { token: string; open: Promise<unknown> } | undefined;
/** Every DELETE under /room_keys/ a page made: none, as only apps/api deletes an old backup. */
const backupDeletes: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (init?.method === "DELETE" && url.includes("/room_keys/")) backupDeletes.push(url);
  const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
  const held = heldBackup;
  if (held !== undefined && held.token === token && init?.method === "PUT" && url.includes("/room_keys/keys")) {
    return held.open.then(() => realFetch(input, init));
  }
  if (token !== undefined && url.includes("/sendToDevice/m.room.encrypted/") && typeof init?.body === "string") {
    const { messages } = JSON.parse(init.body) as { messages: Record<string, Record<string, unknown>> };
    const sent = olmSentBy.get(token) ?? new Set<string>();
    for (const [user, devices] of Object.entries(messages))
      for (const device of Object.keys(devices)) sent.add(`${user}|${device}`);
    olmSentBy.set(token, sent);
  }
  return realFetch(input, init);
}, realFetch);

const devices: Device[] = [];
const blocked: string[] = [];
/** apps/api's homeserver client, which alone keeps a block on the chat side. */
const api = createChatServer({ origin: SYNAPSE, fetch: realFetch, sign: createTicketSigner(API_KEY) });
const localOf = (userId: string) => userId.slice(1, userId.indexOf(":")) as Localpart;
const reports: { by: string; chatId: string; report: ChatReport }[] = [];

/** A member; their account is made by their first sign-in. */
function newMember(): Member {
  const localpart = newLocalpart();
  return { localpart, userId: `@${localpart}:${SERVER}` };
}

/**
 * A new browser for `member`: the ticket sign-in on a fresh device, then the page's openChat runs on it. `callbacks`
 * stand in for the page's own, as an intruder's client would.
 */
async function signIn(member: Member, callbacks?: CryptoCallbacks): Promise<Device> {
  const id = random("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 16);
  const signedIn = await ticketSignIn(SYNAPSE, member.localpart, id);
  const token = signedIn.token;
  const session: ChatSession = {
    accessToken: token,
    userId: member.userId,
    deviceId: id,
    expiresAtMs: Date.now() + (signedIn.expiresInMs ?? 0),
    storageKey: crypto.getRandomValues(new Uint8Array(32)),
    newDevice: true,
  };
  let client: Client | undefined;
  let state: ChatState = { kind: "signing_in" };
  const chat = await openChat(
    session,
    {
      baseUrl: SYNAPSE,
      takenOver: new AbortController().signal,
      onState: (next) => (state = next),
      onSignedOut: () => (state = { kind: "error", code: "session_refused" }),
      door: {
        claim: () => Promise.resolve("claimed"),
        release: () => Promise.resolve(),
        interrupted: () => Promise.resolve(),
        archive: () => doorArchive(SYNAPSE, member.localpart),
        restart: () => undefined,
        lost: () => undefined,
        renew: () => undefined,
        pushKey: () => Promise.resolve(null),
        logOut: () => Promise.resolve(true),
        names: () => Promise.resolve(null),
        deleteMedia: () => Promise.resolve(true),
        // The door's block and report stand in for apps/api's: the block is made as the API makes it, the report kept here.
        block: (chatId) => {
          blocked.push(`${member.userId} ${chatId}`);
          return api.ignore(member.localpart as Localpart, [localOf(chatId)], true);
        },
        report: (chatId, report) => (reports.push({ by: member.userId, chatId, report }), Promise.resolve("reported")),
      },
      openWith: null,
      seen: () => true,
    },
    (session, baseUrl, own) => {
      const made = chatClient(session, baseUrl, callbacks ?? own);
      watchMatrix(made);
      const init = made.initRustCrypto.bind(made);
      made.initRustCrypto = (options) => init({ ...options, useIndexedDB: false });
      client = made;
      return made;
    },
  );
  if (client === undefined) throw new Error("openChat made no client");
  const device = { id, token, client, chat, state: () => state };
  devices.push(device);
  return device;
}

const stateOf = <K extends ChatState["kind"]>(device: Device, kind: K) =>
  until(`${device.id} reaches ${kind}`, () => {
    const state = device.state();
    if (state.kind === "error") throw new Error(`${device.id}: error ${state.code}`);
    return state.kind === kind ? (state as Extract<ChatState, { kind: K }>) : undefined;
  }).catch((error: unknown) => {
    // Where it stopped, for a run that times out.
    throw new Error(`${String(error)} (still ${device.state().kind})`, { cause: error });
  });

/** Setup with a generated recovery key, as the page runs it: the key is shown, saved, then the vault and backup made. */
async function setUp(device: Device): Promise<{ key: string; conversations: Conversations }> {
  const shown = await stateOf(device, "save_key");
  shown.save();
  return { key: shown.key, conversations: (await stateOf(device, "ready")).conversations };
}

/** Watches one conversation until `done` holds for a view, and returns that view and every view seen before it. */
async function viewUntil(
  conversations: Conversations,
  id: ConversationId,
  what: string,
  done: (v: ConversationView) => boolean,
  ms = STEP_MS,
) {
  const seen: ConversationView[] = [];
  let match: ConversationView | undefined;
  const stop = conversations.watch(id, (view) => {
    if (view === null || match !== undefined) return;
    seen.push(view);
    if (done(view)) match = view;
  });
  try {
    return { view: await until(what, () => match, ms), seen };
  } finally {
    stop();
  }
}

const texts = (view: ConversationView) => view.messages.flatMap((m) => (m.kind === "text" ? [m.text] : []));
const hasText = (text: string) => (view: ConversationView) => texts(view).includes(text);
/** The raw room events a device holds for a room, as Synapse sent them. */
const rawEvents = (device: Device, id: string) => device.client.getRoom(id)?.getLiveTimeline().getEvents() ?? [];

/** A request from one member, until it reaches the other. */
async function conversationBetween(from: Conversations, to: Conversations, toId: string, intro?: string) {
  const id = await from.start(toId, intro);
  if (id === null) throw new Error("start returned null");
  let found: true | undefined;
  const stop = to.watchList((list) => (found ||= list.some((c) => c.id === id && c.request) || undefined));
  try {
    await until("the request reaches the invitee", () => found);
  } finally {
    stop();
  }
  return id;
}

const SYNAPSE_DB = process.env.SYNAPSE_DB_CONTAINER ?? "unset-fulltest-synapse-db-1";

/** A compromised homeserver's own step: the member's vault key and key backup go, straight from its database. */
function wipeVault(userId: string) {
  const sql =
    `DELETE FROM account_data WHERE user_id = '${userId}' AND account_data_type = 'm.secret_storage.default_key'; ` +
    `UPDATE e2e_room_keys_versions SET deleted = 1 WHERE user_id = '${userId}'`;
  const run = Bun.spawnSync([
    "docker",
    "exec",
    SYNAPSE_DB,
    "psql",
    "-U",
    "synapse",
    "-d",
    "synapse",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql,
  ]);
  if (run.exitCode !== 0) throw new Error(`wipeVault: ${run.stderr.toString()}`);
}

/**
 * A compromised homeserver resets `member`'s cross-signing behind their back: no door, ticket or envelope can while a
 * vault exists (ticket-login.test.ts), so it wipes the vault from its database first, then passes `org.unset.reset`
 * with a reset ticket and signs a browser of its own with the new key.
 */
async function resetIdentity(member: Member): Promise<Device> {
  const intruder = await signIn(member, {
    getSecretStorageKey: ({ keys }) =>
      Promise.resolve([Object.keys(keys)[0] ?? "", crypto.getRandomValues(new Uint8Array(32))]),
  });
  // Locked, or interrupted once an earlier reset left no vault.
  await until(`${intruder.id} opens`, () => ["locked", "interrupted"].includes(intruder.state().kind) || undefined);
  wipeVault(member.userId);
  await intruder.client.getCrypto()?.bootstrapCrossSigning({
    setupNewCrossSigning: true,
    authUploadDeviceSigningKeys: async (makeRequest) => {
      const session = await makeRequest(null).then(
        () => undefined,
        (e: unknown) => (e as { data?: { session?: string } }).data?.session,
      );
      await makeRequest(await resetAuth(member.localpart, session));
    },
  });
  return intruder;
}

let alice: Member;
let bob: Member;
let a: Device;
let b1: Device;
let aChat: Conversations;
let bChat: Conversations;
let bobKey: string;
let firstRoom: ConversationId;

beforeAll(() => {
  [alice, bob] = [newMember(), newMember()];
});

afterAll(() => {
  for (const device of devices) device.chat.stop();
  globalThis.fetch = realFetch;
});

describe("two members chat end to end", () => {
  test("0. a setup left before the key is confirmed leaves no identity: the next browser shows a fresh key", async () => {
    const carol = newMember();
    const first = await signIn(carol);
    const shown = await stateOf(first, "save_key");
    expect(await first.client.getCrypto()?.userHasCrossSigningKeys(carol.userId, true)).toBe(false);
    first.chat.stop();
    const second = await signIn(carol);
    const again = await stateOf(second, "save_key");
    expect(again.key).not.toBe(shown.key);
    second.chat.stop();
  }, 120_000);

  test("1. each sets up chat with a generated recovery key: cross-signing, vault and backup", async () => {
    [a, b1] = await Promise.all([signIn(alice), signIn(bob)]);
    const [mine, theirs] = await Promise.all([setUp(a), setUp(b1)]);
    aChat = mine.conversations;
    bChat = theirs.conversations;
    bobKey = theirs.key;
    for (const device of [a, b1]) {
      const crypto = device.client.getCrypto();
      expect(await crypto?.isCrossSigningReady()).toBe(true);
      expect(await crypto?.isSecretStorageReady()).toBe(true);
      expect(await crypto?.getActiveSessionBackupVersion()).not.toBeNull();
    }
  }, 120_000);

  test("2 and 7. a request carries one intro, which the invitee decrypts before accepting; nothing more goes before", async () => {
    // INTRO_MAX characters of three UTF-8 bytes each: the most the policy's ciphertext cap must take.
    const tail = "\nabout the flat";
    const intro = "€".repeat(INTRO_MAX - tail.length) + tail;
    firstRoom = await conversationBetween(aChat, bChat, bob.userId, intro);
    const { view } = await viewUntil(bChat, firstRoom, "B reads the intro", (v) => v.intro === intro);
    expect(view.composer).toBe("request");
    expect(view.messages).toEqual([]);
    expect(view.conversation.request).toBe(true);
    // A sees their intro sent, and waits.
    await viewUntil(aChat, firstRoom, "A's intro is sent", (v) => v.composer === "waiting" && hasText(intro)(v));

    // The page itself will not send while the other person has not joined.
    expect(await aChat.send(firstRoom, "before the accept")).toBe(false);
    // The SDK, made to send anyway, is refused by Synapse: the intro was the one message.
    const refused = await a.client.sendTextMessage(firstRoom, "before the accept").then(
      () => null,
      (error: { errcode?: string; httpStatus?: number }) => ({ status: error.httpStatus, errcode: error.errcode }),
    );
    expect(refused).toEqual({ status: 403, errcode: "M_FORBIDDEN" });
    for (const event of rawEvents(a, firstRoom))
      if (event.status === EventStatus.NOT_SENT) a.client.cancelPendingEvent(event);
    // Nothing but state reached the invitee's timeline.
    expect(
      rawEvents(b1, firstRoom)
        .filter((e) => !e.isState())
        .map((e) => e.getType()),
    ).toEqual([]);

    expect(await bChat.accept(firstRoom)).toBe(true);
    await viewUntil(bChat, firstRoom, "B has the intro in the conversation", hasText(intro));
  }, 60_000);

  test(`3. ${ROUNDS} fresh requests: the inviter's first message after the accept decrypts on the other side`, async () => {
    // The room policy lets a new account send 10 requests a day, so the two members take turns inviting.
    const failures: string[] = [];
    let unreadableFirst = 0;
    const sides = [
      { name: "A", device: () => a, chat: () => aChat, member: () => alice },
      { name: "B", device: () => b1, chat: () => bChat, member: () => bob },
    ] as const;
    for (let round = 0; round < ROUNDS; round++) {
      const [from, to] = round % 2 === 0 ? sides : [sides[1], sides[0]];
      // Round 0 is the request of test 2, already accepted.
      const id = round === 0 ? firstRoom : await conversationBetween(from.chat(), to.chat(), to.member().userId);
      if (round !== 0) expect(await to.chat().accept(id)).toBe(true);
      await viewUntil(from.chat(), id, `round ${round}: composer on`, (v) => v.composer === "on");
      const text = `round ${round} from ${from.name}`;
      expect(await from.chat().send(id, text)).toBe(true);
      try {
        const { seen } = await viewUntil(to.chat(), id, `round ${round}: decrypted`, hasText(text));
        if (seen.some((v) => v.messages.some((m) => m.kind === "unreadable"))) unreadableFirst++;
      } catch {
        const event = rawEvents(to.device(), id).findLast((e) => e.getSender() === from.member().userId);
        failures.push(`round ${round} ${from.name}->${to.name}: ${event?.decryptionFailureReason ?? "no event"}`);
      }
    }
    // A message shown unreadable before its key arrives is a failure the member sees, so it counts too.
    expect({ failures, unreadableFirst }).toEqual({ failures: [], unreadableFirst: 0 });
  }, 600_000);

  test("4. messages decrypt both ways", async () => {
    expect(await bChat.send(firstRoom, "hello from B")).toBe(true);
    await viewUntil(aChat, firstRoom, "A reads B", hasText("hello from B"));
    expect(await aChat.send(firstRoom, "hello from A")).toBe(true);
    await viewUntil(bChat, firstRoom, "B reads A", hasText("hello from A"));
  }, 60_000);

  let b2: Device;
  test("5. B's new browser without the recovery key is locked, gets no room key and reads nothing new", async () => {
    b2 = await signIn(bob);
    await stateOf(b2, "locked");
    const aCrypto = a.client.getCrypto();
    // A knows the device, and that B has not signed it.
    const status = await until("A sees B's new device", async () => {
      const known = (await aCrypto?.getUserDeviceInfo([bob.userId], true))?.get(bob.userId)?.has(b2.id);
      return known ? aCrypto?.getDeviceVerificationStatus(bob.userId, b2.id) : undefined;
    });
    expect(status?.signedByOwner).toBe(false);

    const text = "sent while B2 is locked";
    expect(await aChat.send(firstRoom, text)).toBe(true);
    await viewUntil(bChat, firstRoom, "B1 reads it", hasText(text));
    const onB2 = await until("the message reaches B2", () =>
      rawEvents(b2, firstRoom).findLast((e) => e.getType() === "m.room.encrypted" || e.isDecryptionFailure()),
    );
    // Give a late key every chance to arrive: B1 read the message, then B2 still cannot.
    await Bun.sleep(5_000);
    expect(onB2.isDecryptionFailure()).toBe(true);
    expect(b2.state().kind).toBe("locked");

    const aSent = olmSentBy.get(a.token) ?? new Set();
    expect(aSent.has(`${bob.userId}|${b1.id}`)).toBe(true);
    expect(aSent.has(`${bob.userId}|${b2.id}`)).toBe(false);
  }, 120_000);

  let b3: Device;
  test("6. B's third browser enters the recovery key: cross-signed, history from the backup, a key backed up later, new messages too", async () => {
    // History comes from B1's backup uploads, which wait up to 10 s; let them finish so the check is of the restore.
    const sessions = rawEvents(b1, firstRoom)
      .filter((e) => e.getWireType() === "m.room.encrypted")
      .map((e) => String(e.getWireContent().session_id));
    const version = await b1.client.getCrypto()?.getActiveSessionBackupVersion();
    await until("B1's backup holds the room's sessions", async () => {
      const path = `/_matrix/client/v3/room_keys/keys/${encodeURIComponent(firstRoom)}?version=${version}`;
      const res = await realFetch(`${SYNAPSE}${path}`, { headers: { authorization: `Bearer ${b1.token}` } });
      const held = Object.keys(((await res.json()) as { sessions?: object }).sessions ?? {});
      return sessions.every((s) => held.includes(s)) || undefined;
    });

    // A message on a new session whose key B1 holds back from the backup until after B3 has unlocked.
    let release = () => {};
    heldBackup = { token: b1.token, open: new Promise((resolve) => (release = () => resolve(undefined))) };
    await a.client.getCrypto()?.forceDiscardSession(firstRoom);
    const late = "backed up after B3 unlocked";
    expect(await aChat.send(firstRoom, late)).toBe(true);
    await viewUntil(bChat, firstRoom, "B1 reads the late message", hasText(late));

    b3 = await signIn(bob);
    const locked = await stateOf(b3, "locked");
    expect(await locked.unlock("EsTc LW2K PGiF wKEo")).toBe("wrong_key");
    expect(await locked.unlock(bobKey)).toBe("unlocked");
    const ready = await stateOf(b3, "ready");
    expect((await b3.client.getCrypto()?.getDeviceVerificationStatus(bob.userId, b3.id))?.crossSigningVerified).toBe(
      true,
    );

    const history = ["round 0 from A", "hello from B", "hello from A", "sent while B2 is locked"];
    const { view } = await viewUntil(ready.conversations, firstRoom, "B3 reads the history", (v) =>
      history.every((t) => texts(v).includes(t)),
    );
    expect(texts(view)).not.toContain(late);
    expect(view.messages.at(-1)?.kind).toBe("unreadable");
    // B1 uploads the key now; B3 reads the message with nothing new sent to it.
    release();
    heldBackup = undefined;
    await viewUntil(ready.conversations, firstRoom, "B3 reads the late message from the backup", hasText(late), 60_000);

    await until(
      "A sees B3 signed",
      async () =>
        (await a.client.getCrypto()?.getDeviceVerificationStatus(bob.userId, b3.id))?.signedByOwner || undefined,
    );
    expect(await aChat.send(firstRoom, "after B3 unlocked")).toBe(true);
    await viewUntil(ready.conversations, firstRoom, "B3 reads the new message", hasText("after B3 unlocked"));

    // B2, still locked, got no key at any point.
    expect((olmSentBy.get(a.token) ?? new Set()).has(`${bob.userId}|${b2.id}`)).toBe(false);
    expect(b2.state().kind).toBe("locked");
  }, 240_000);

  test("6b. B gets a new recovery key in B3: the old key stops unlocking, the history stays readable with the new one, and the old backup is archived, not deleted", async () => {
    const oldVersion = await b3.client.getCrypto()?.getActiveSessionBackupVersion();
    const ready = await stateOf(b3, "ready");
    ready.newKey();
    const shown = await stateOf(b3, "save_key");
    expect(shown.cancel).toBeDefined();
    expect(shown.key).not.toBe(bobKey);
    shown.save();
    await stateOf(b3, "ready");
    const version = await b3.client.getCrypto()?.getActiveSessionBackupVersion();
    expect(version).not.toBeNull();
    expect(version).not.toBe(oldVersion);
    expect(backupDeletes).toEqual([]);
    const backup = await realFetch(`${SYNAPSE}/_matrix/client/v3/room_keys/version/${String(oldVersion)}`, {
      headers: { authorization: `Bearer ${b3.token}` },
    });
    expect(backup.status).toBe(200);
    const archive = await b3.client.http.authedRequest<{ vaults: { backup_version: string }[] }>(
      Method.Get,
      `/user/${encodeURIComponent(bob.userId)}/account_data/${ARCHIVE_TYPE}`,
    );
    expect(archive.vaults.map((v) => v.backup_version)).toContain(String(oldVersion));

    const b4 = await signIn(bob);
    const locked = await stateOf(b4, "locked");
    expect(await locked.unlock(bobKey)).toBe("wrong_key");
    expect(await locked.unlock(shown.key)).toBe("unlocked");
    const history = ["round 0 from A", "hello from B", "hello from A", "sent while B2 is locked", "after B3 unlocked"];
    const fresh = await stateOf(b4, "ready");
    await viewUntil(
      fresh.conversations,
      firstRoom,
      "B4 reads the whole history from the new backup",
      (v) => history.every((t) => texts(v).includes(t)),
      60_000,
    );
    bobKey = shown.key;
  }, 240_000);

  test("7. a plain m.room.message is refused by Synapse in an accepted conversation", async () => {
    const res = await realFetch(
      `${SYNAPSE}/_matrix/client/v3/rooms/${encodeURIComponent(firstRoom)}/send/m.room.message/plain${Date.now()}`,
      {
        method: "PUT",
        headers: { authorization: `Bearer ${a.token}`, "content-type": "application/json" },
        body: JSON.stringify({ msgtype: "m.text", body: "in the clear" }),
      },
    );
    expect({ status: res.status, errcode: ((await res.json()) as { errcode?: string }).errcode }).toEqual({
      status: 403,
      errcode: "M_FORBIDDEN",
    });
  });

  test("8. B's security key is reset behind B's back: A is warned, A's send is held until A accepts the new key", async () => {
    const intruder = await resetIdentity(bob);

    const { view } = await viewUntil(aChat, firstRoom, "A is warned", (v) => v.composer === "key_changed", 60_000);
    expect(view.messages.length).toBeGreaterThan(0);
    expect(await aChat.send(firstRoom, "held")).toBe(false);
    expect((olmSentBy.get(a.token) ?? new Set()).has(`${bob.userId}|${intruder.id}`)).toBe(false);

    // matrix-js-sdk alone does not hold it: made to send anyway, it shares the room key with the intruder's browser,
    // once A has its signature by B's new key. The warning can come first: the new identity lands before the
    // intruder's device signature, and a device seen unsigned is withheld (m.unverified).
    await until(
      "A sees the intruder signed",
      async () =>
        (await a.client.getCrypto()?.getDeviceVerificationStatus(bob.userId, intruder.id))?.signedByOwner || undefined,
    );
    await a.client.sendTextMessage(firstRoom, "past the page's hold");
    expect((olmSentBy.get(a.token) ?? new Set()).has(`${bob.userId}|${intruder.id}`)).toBe(true);

    // The member's press pins the new key; sending resumes.
    expect(await aChat.acceptKey(firstRoom)).toBe(true);
    await viewUntil(aChat, firstRoom, "A's composer is on again", (v) => v.composer === "on");
    expect(await aChat.send(firstRoom, "after accepting the new key")).toBe(true);
  }, 120_000);

  test("9. after another reset, a new chat with B is held for one who knew B's key, and not for a stranger", async () => {
    // A sent all 10 requests a young account may send in a day (test 3), so D, who knew B's key, starts the new chat.
    const [dana, carol] = [newMember(), newMember()];
    const [d, c] = await Promise.all([signIn(dana), signIn(carol)]);
    const [{ conversations: dChat }, { conversations: cChat }] = await Promise.all([setUp(d), setUp(c)]);
    const before = await conversationBetween(dChat, bChat, bob.userId);
    expect(await bChat.accept(before)).toBe(true);
    await viewUntil(dChat, before, "D's composer is on", (v) => v.composer === "on");
    expect(await dChat.send(before, "before the reset")).toBe(true);

    const intruder = await resetIdentity(bob);
    await viewUntil(dChat, before, "D is warned in the old chat", (v) => v.composer === "key_changed", 60_000);

    // (a) A brand-new chat: held from the moment B is in, before anything is sent.
    const held = await conversationBetween(dChat, bChat, bob.userId);
    expect(await bChat.accept(held)).toBe(true);
    const { seen } = await viewUntil(dChat, held, "D is warned in the new chat", (v) => v.composer === "key_changed");
    expect(seen.map((v) => v.composer).filter((k) => k !== "waiting" && k !== "key_changed")).toEqual([]);
    expect(await dChat.send(held, "held")).toBe(false);
    expect(rawEvents(d, held).filter((e) => !e.isState())).toEqual([]);
    expect((olmSentBy.get(d.token) ?? new Set()).has(`${bob.userId}|${intruder.id}`)).toBe(false);

    // (b) C never saw B's old key: there is nothing to warn about.
    const fresh = await conversationBetween(cChat, bChat, bob.userId);
    expect(await bChat.accept(fresh)).toBe(true);
    const onC = await viewUntil(cChat, fresh, "C's composer is on", (v) => v.composer === "on");
    expect(onC.seen.some((v) => v.composer === "key_changed")).toBe(false);
    expect(await cChat.send(fresh, "hello from C")).toBe(true);
  }, 240_000);
});

describe("block and report from chat", () => {
  test("10. B blocks A: A's new request never reaches B, who sees a later one; once unblocked, a request goes again", async () => {
    const [ann, ben] = [newMember(), newMember()];
    const [annDevice, benDevice] = await Promise.all([signIn(ann), signIn(ben)]);
    const [{ conversations: annChat }, { conversations: benChat }] = await Promise.all([
      setUp(annDevice),
      setUp(benDevice),
    ]);
    const asked = await conversationBetween(annChat, benChat, ben.userId);
    expect(await benChat.block(asked)).toBe(true);
    expect(blocked).toEqual([`${ben.userId} ${ann.userId}`]);
    await until("B left", () => benDevice.client.getRoom(asked)?.getMyMembership() === "leave" || undefined);
    await until("B ignores A", () => benDevice.client.isUserIgnored(ann.userId) || undefined);
    // Taken as Synapse's own ignore takes it, so A cannot tell; C's request, made after it, reaches B and A's does not.
    const hidden = await annChat.start(ben.userId);
    expect(hidden).not.toBeNull();
    const cat = await ticketSignIn(SYNAPSE);
    const later = await matrix(
      SYNAPSE,
      "POST",
      "/createRoom",
      { preset: "trusted_private_chat", is_direct: true, invite: [ben.userId] },
      cat.token,
    );
    const laterId = String(later.body.room_id);
    await until(
      "C's request reaches B",
      () => benDevice.client.getRoom(laterId)?.getMyMembership() === "invite" || undefined,
    );
    expect(benDevice.client.getRoom(hidden ?? "")).toBeNull();

    // The unblock, as apps/api makes it; B's own token cannot (the edge refuses it).
    expect(await api.ignore(ben.localpart as Localpart, [ann.localpart as Localpart], false)).toBe(true);
    await until("B no longer ignores A", () => !benDevice.client.isUserIgnored(ann.userId) || undefined);
    expect(await conversationBetween(annChat, benChat, ben.userId)).toBeTruthy();
  }, 120_000);

  test("12. a block from a profile keeps the conversation and stops messages both ways until the unblock", async () => {
    const [amy, ken] = [newMember(), newMember()];
    const [amyDevice, kenDevice] = await Promise.all([signIn(amy), signIn(ken)]);
    const [{ conversations: amyChat }, { conversations: kenChat }] = await Promise.all([
      setUp(amyDevice),
      setUp(kenDevice),
    ]);
    const id = await conversationBetween(kenChat, amyChat, amy.userId);
    expect(await amyChat.accept(id)).toBe(true);
    await viewUntil(kenChat, id, "K's composer is on", (v) => v.composer === "on");
    expect(await kenChat.send(id, "before the block")).toBe(true);
    await viewUntil(amyChat, id, "A reads K", hasText("before the block"));

    // As apps/api makes a block from a profile: no leave.
    expect(await api.ignore(amy.localpart as Localpart, [ken.localpart as Localpart], true)).toBe(true);
    const { view } = await viewUntil(amyChat, id, "A sees K blocked", (v) => v.composer === "blocked");
    expect(texts(view)).toContain("before the block");
    expect(await amyChat.send(id, "from the blocker")).toBe(false);
    const forced = (device: Device, text: string) =>
      device.client.sendTextMessage(id, text).then(
        () => null,
        (error: { httpStatus?: number; errcode?: string }) => ({ status: error.httpStatus, errcode: error.errcode }),
      );
    // The server refuses both ways, whatever a page sends.
    expect(await forced(amyDevice, "from the blocker, forced")).toEqual({ status: 403, errcode: "M_FORBIDDEN" });
    expect(await forced(kenDevice, "to the blocker")).toEqual({ status: 403, errcode: "M_FORBIDDEN" });
    for (const device of [amyDevice, kenDevice])
      for (const event of rawEvents(device, id))
        if (event.status === EventStatus.NOT_SENT) device.client.cancelPendingEvent(event);

    expect(await api.ignore(amy.localpart as Localpart, [ken.localpart as Localpart], false)).toBe(true);
    await viewUntil(amyChat, id, "A's composer is on again", (v) => v.composer === "on");
    expect(await amyChat.send(id, "after the unblock")).toBe(true);
    await viewUntil(kenChat, id, "K reads A", hasText("after the unblock"));
    expect(await kenChat.send(id, "back again")).toBe(true);
    await viewUntil(amyChat, id, "A reads K", hasText("back again"));
  }, 120_000);

  test("11. a report sends the reported message's decrypted text and the earlier ones the reporter chose", async () => {
    const [cat, dan] = [newMember(), newMember()];
    const [catDevice, danDevice] = await Promise.all([signIn(cat), signIn(dan)]);
    const [{ conversations: catChat }, { conversations: danChat }] = await Promise.all([
      setUp(catDevice),
      setUp(danDevice),
    ]);
    const id = await conversationBetween(catChat, danChat, dan.userId);
    expect(await danChat.accept(id)).toBe(true);
    await viewUntil(catChat, id, "C's composer is on", (v) => v.composer === "on");
    for (const text of ["one", "two", "three"]) {
      expect(await catChat.send(id, text)).toBe(true);
      await viewUntil(catChat, id, `${text} is sent`, (v) => v.messages.at(-1)?.delivery === "sent");
    }
    const { view } = await viewUntil(danChat, id, "D reads three", hasText("three"));
    const reported = view.messages.find((m) => m.kind === "text" && m.text === "three");
    expect(await danChat.report(id, "harassment", reported?.id ?? "", 1)).toBe("reported");
    expect(reports).toMatchObject([
      {
        by: dan.userId,
        chatId: cat.userId,
        report: {
          reason: "harassment",
          message: { mine: false, text: "three" },
          earlier: [{ mine: false, text: "two" }],
        },
      },
    ]);
  }, 120_000);
});

describe("history in a new browser (report #3)", () => {
  test("13. a browser that sent and received, then never came back: the next one reads it all with the recovery key", async () => {
    const [ken, amy] = [newMember(), newMember()];
    const [kenOld, amyDevice] = await Promise.all([signIn(ken), signIn(amy)]);
    const [{ key, conversations: kenChat }, { conversations: amyChat }] = await Promise.all([
      setUp(kenOld),
      setUp(amyDevice),
    ]);
    const id = await conversationBetween(kenChat, amyChat, amy.userId);
    expect(await amyChat.accept(id)).toBe(true);
    await viewUntil(kenChat, id, "K's composer is on", (v) => v.composer === "on");
    expect(await kenChat.send(id, "sent by the old browser")).toBe(true);
    await viewUntil(amyChat, id, "A reads K", hasText("sent by the old browser"));
    expect(await amyChat.send(id, "received by the old browser")).toBe(true);
    await viewUntil(kenChat, id, "K reads A", hasText("received by the old browser"));

    // Both keys reach the sender's own backup at once, not after the SDK's random wait of up to 10 s.
    const sessions = new Set(
      rawEvents(kenOld, id)
        .filter((e) => e.getWireType() === "m.room.encrypted")
        .map((e) => String(e.getWireContent().session_id)),
    );
    expect(sessions.size).toBe(2);
    const version = await kenOld.client.getCrypto()?.getActiveSessionBackupVersion();
    await until(
      "K's old browser backs up both keys",
      async () => {
        const path = `/_matrix/client/v3/room_keys/keys/${encodeURIComponent(id)}?version=${version}`;
        const res = await realFetch(`${SYNAPSE}${path}`, { headers: { authorization: `Bearer ${kenOld.token}` } });
        const held = Object.keys(((await res.json()) as { sessions?: object }).sessions ?? {});
        return [...sessions].every((s) => held.includes(s)) || undefined;
      },
      3_000,
    );
    kenOld.chat.stop();

    const kenNew = await signIn(ken);
    expect(await (await stateOf(kenNew, "locked")).unlock(key)).toBe("unlocked");
    const ready = await stateOf(kenNew, "ready");
    await viewUntil(ready.conversations, id, "K's new browser reads the history", (v) =>
      ["sent by the old browser", "received by the old browser"].every((t) => texts(v).includes(t)),
    );
  }, 120_000);
});

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
