// "Lost your passkey and recovery key?", headless against Synapse from the root compose.yaml's `chat` profile
// (deploy/services/synapse/README.md, "Run it"), on the page's own matrix/ adapter and matrix-js-sdk's real Rust crypto,
// its store in memory as in two-members.test.ts. A member with a vault loses everything twice; each time the page,
// back from its hop with the API's erase-key ticket (`org.unset.force_reset`), archives the vault, replaces the
// identity and sets up a fresh key, keeping the old backup. The partner is warned of each key change. In a fresh
// browser, each old recovery key alone opens its own era, and once both are in, the current backup holds every era.
// Last, the API's history deletion (apps/api adapters/chat-server deleteHistory; its passkey gate is the API's
// routes.test.ts) leaves the old eras unreadable for good. Needs SYNAPSE_URL; it fails, not skips, without it. Not part
// of `bun run check`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createChatServer, createTicketSigner } from "../../api/src/adapters/chat-server/index.ts";
import type { Localpart } from "../../api/src/domains/chat/account.ts";
import {
  API_KEY,
  doorArchive,
  forceResetEnvelope,
  newDeviceId,
  newLocalpart,
  signIn as ticketSignIn,
} from "../../chat-server-policy/test/ticket.ts";
import type { ChatState } from "../src/core/chat.ts";
import type { ConversationId, Conversations, ConversationView } from "../src/core/conversations.ts";
import { type Chat, chatClient, openChat } from "../src/matrix/client.ts";
import { refusedCalls, watchMatrix } from "./matrix-calls.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("SYNAPSE_URL is required: see deploy/services/synapse/README.md");
const SERVER = process.env.SERVER_NAME ?? "unset.test";
const STEP_MS = 30_000;

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request and room key at these levels.
console.debug = console.info = () => undefined;

type Member = { readonly localpart: string; readonly userId: string };
type Browser = Awaited<ReturnType<typeof browser>>;
const chats: Chat[] = [];
afterAll(() => {
  for (const chat of chats) chat.stop();
});

const newMember = (): Member => {
  const localpart = newLocalpart();
  return { localpart, userId: `@${localpart}:${SERVER}` };
};

/** Polls `read` until it gives a value, or fails with `what`. */
async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

/** A new browser for `member`, with nothing of an earlier one; `forceResetEnvelope` as back from the lost hop. */
async function browser(member: Member, forceResetEnvelope: string | null = null) {
  const signedIn = await ticketSignIn(SYNAPSE, member.localpart, newDeviceId());
  let state: ChatState = { kind: "signing_in" };
  let client: ReturnType<typeof chatClient> | undefined;
  const chat = await openChat(
    {
      accessToken: signedIn.token,
      userId: member.userId,
      deviceId: signedIn.deviceId,
      expiresAtMs: Date.now() + 3_600_000,
      storageKey: crypto.getRandomValues(new Uint8Array(32)),
      newDevice: true,
    },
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
        block: () => Promise.resolve(false),
        report: () => Promise.resolve("failed"),
      },
      openWith: null,
      forceResetEnvelope,
      seen: () => true,
    },
    (session, baseUrl, own) => {
      const made = chatClient(session, baseUrl, own);
      watchMatrix(made);
      const init = made.initRustCrypto.bind(made);
      made.initRustCrypto = (options) => init({ ...options, useIndexedDB: false });
      client = made;
      return made;
    },
  );
  chats.push(chat);
  if (client === undefined) throw new Error("openChat made no client");
  const reached = <K extends ChatState["kind"]>(kind: K, ms = STEP_MS) =>
    until(
      `${signedIn.deviceId} reaches ${kind}`,
      () => {
        if (state.kind === "error") throw new Error(`${signedIn.deviceId}: error ${state.code}`);
        return state.kind === kind ? (state as Extract<ChatState, { kind: K }>) : undefined;
      },
      ms,
    );
  return {
    token: signedIn.token,
    client,
    chat,
    reached,
    failed: () => (state.kind === "error" ? state.code : undefined),
  };
}

/** Setup as the page runs it: the key shown, saved, then the vault and backup made. */
async function setUp(device: Browser) {
  const shown = await device.reached("save_key");
  shown.save();
  return { key: shown.key, conversations: (await device.reached("ready", 60_000)).conversations };
}

/** Watches one conversation until `done` holds, and returns that view. */
async function viewUntil(
  conversations: Conversations,
  id: ConversationId,
  what: string,
  done: (v: ConversationView) => boolean,
  ms = STEP_MS,
) {
  let match: ConversationView | undefined;
  const stop = conversations.watch(id, (view) => {
    if (view !== null && match === undefined && done(view)) match = view;
  });
  try {
    return await until(what, () => match, ms);
  } finally {
    stop();
  }
}

const texts = (view: ConversationView) => view.messages.flatMap((m) => (m.kind === "text" ? [m.text] : []));
const hasAll = (wanted: readonly string[]) => (view: ConversationView) => wanted.every((t) => texts(view).includes(t));

async function post(token: string, path: string, body: object) {
  const res = await fetch(`${SYNAPSE}/_matrix/client/v3${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function api(token: string, path: string) {
  const res = await fetch(`${SYNAPSE}/_matrix/client/v3${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Until `device`'s current backup holds the sessions of the room's messages that read as one of `wanted`. */
async function backedUp(device: Browser, room: string, wanted: readonly string[]) {
  const version = await device.client.getCrypto()?.getActiveSessionBackupVersion();
  if (version == null) throw new Error("no active backup");
  const sessions = (device.client.getRoom(room)?.getLiveTimeline().getEvents() ?? [])
    .filter((e) => e.getWireType() === "m.room.encrypted" && wanted.includes(String(e.getContent().body)))
    .map((e) => String(e.getWireContent().session_id));
  expect(sessions).toHaveLength(wanted.length);
  await until(
    `backup ${version} holds the room`,
    async () => {
      const held = Object.keys(
        ((await api(device.token, `/room_keys/keys/${encodeURIComponent(room)}?version=${version}`)).body.sessions as
          object | undefined) ?? {},
      );
      return sessions.every((s) => held.includes(s)) || undefined;
    },
    60_000,
  );
  return version;
}

const ERA = (n: number) => [`era ${n} from alice`, `era ${n} from bob`];

let alice: Member;
let bob: Member;
let bobChat: Conversations;
let room: ConversationId;
const keys: string[] = [];
const versions: string[] = [];
let current: Browser;

beforeAll(() => {
  [alice, bob] = [newMember(), newMember()];
});

/** Both write the era's two messages, each reads them, and alice's backup holds them. */
async function writeEra(n: number, aliceChat: Conversations) {
  const [mine, theirs] = ERA(n);
  expect(await aliceChat.send(room, mine ?? "")).toBe(true);
  await viewUntil(bobChat, room, `bob reads era ${n}`, hasAll([mine ?? ""]));
  expect(await bobChat.send(room, theirs ?? "")).toBe(true);
  await viewUntil(aliceChat, room, `alice reads era ${n}`, hasAll(ERA(n)));
  versions.push(await backedUp(current, room, ERA(n)));
}

/** Alice lost everything: a new browser back from the hop, the click, a fresh key; bob is warned and accepts it. */
async function loseEverything() {
  const lost = await browser(alice, await forceResetEnvelope(alice.localpart));
  const confirm = await lost.reached("lost_confirm");
  confirm.reset();
  const { key, conversations } = await setUp(lost);
  keys.push(key);
  current = lost;
  await viewUntil(bobChat, room, "bob is warned of alice's new key", (v) => v.composer === "key_changed", 60_000);
  expect(await bobChat.acceptKey(room)).toBe(true);
  await viewUntil(bobChat, room, "bob's composer is on again", (v) => v.composer === "on");
  await viewUntil(conversations, room, "alice's composer is on", (v) => v.composer === "on");
  return conversations;
}

test("a member with a vault loses everything twice; every old era stays on the server", async () => {
  const [a, b] = [await browser(alice), await browser(bob)];
  const [{ key, conversations: aliceChat }, { conversations }] = await Promise.all([setUp(a), setUp(b)]);
  keys.push(key);
  bobChat = conversations;
  current = a;
  const id = await aliceChat.start(bob.userId);
  if (id === null) throw new Error("start returned null");
  room = id;
  let seen: true | undefined;
  // The list is read asynchronously (each partner's verification status), so the watch stays until it has come.
  const stop = bobChat.watchList((list) => (seen ||= list.some((c) => c.id === room) || undefined));
  await until("bob sees the request", () => seen).finally(stop);
  expect(await bobChat.accept(room)).toBe(true);
  await viewUntil(aliceChat, room, "alice's composer is on", (v) => v.composer === "on");
  await writeEra(1, aliceChat);

  // A slow click: the ticket ran out while the member read the screen. The reset fails and changes nothing.
  const vaultKey = `/user/${encodeURIComponent(alice.userId)}/account_data/m.secret_storage.default_key`;
  const master = async () =>
    (await post(current.token, "/keys/query", { device_keys: { [alice.userId]: [] } })).body.master_keys;
  const [keyBefore, masterBefore] = [await api(current.token, vaultKey), await master()];
  const short = { exp: Math.floor(Date.now() / 1000) + 2 };
  const slow = await browser(alice, await forceResetEnvelope(alice.localpart, short));
  const slowClick = await slow.reached("lost_confirm");
  await Bun.sleep(3_000);
  slowClick.reset();
  expect(await until("the slow reset fails", () => slow.failed())).toBe("setup_failed");
  expect(await api(current.token, vaultKey)).toEqual(keyBefore);
  expect(await master()).toEqual(masterBefore);
  slow.chat.stop();

  await writeEra(2, await loseEverything());
  await writeEra(3, await loseEverything());

  expect(new Set(keys).size).toBe(3);
  expect(new Set(versions).size).toBe(3);
  // The current backup is the newest; every older one still answers, its keys included.
  expect((await api(current.token, "/room_keys/version")).body.version).toBe(versions[2]);
  for (const version of versions.slice(0, 2)) {
    expect((await api(current.token, `/room_keys/version/${version}`)).status).toBe(200);
    const kept = await api(current.token, `/room_keys/keys?version=${version}`);
    expect(Object.keys((kept.body.rooms as object | undefined) ?? {})).toContain(room);
  }
}, 600_000);

test("in a fresh browser each old key alone opens its own era, and then the current key reads all three", async () => {
  const fresh = await browser(alice);
  const locked = await fresh.reached("locked");
  expect(await locked.unlock(keys[0] ?? "")).toBe("wrong_key");
  expect(await locked.unlock(keys[2] ?? "")).toBe("unlocked");
  const ready = await fresh.reached("ready");
  await viewUntil(ready.conversations, room, "era 3 with the current key", hasAll(ERA(3)));

  expect(await ready.oldKey("EsTc LW2K PGiF wKEo")).toBe("wrong_key");
  expect(await ready.oldKey(keys[2] ?? "")).toBe("wrong_key");
  expect(await ready.oldKey(keys[0] ?? "")).toBe("unlocked");
  const one = await viewUntil(ready.conversations, room, "era 1 with the era-1 key", hasAll(ERA(1)), 60_000);
  for (const text of ERA(2)) expect(texts(one)).not.toContain(text);
  expect(await ready.oldKey(keys[1] ?? "")).toBe("unlocked");
  await viewUntil(ready.conversations, room, "era 2 with the era-2 key", hasAll(ERA(2)), 60_000);

  // The imported keys went into the current backup: a later browser with only today's key reads every era.
  current = fresh;
  await backedUp(fresh, room, [...ERA(1), ...ERA(2), ...ERA(3)]);
  const later = await browser(alice);
  expect(await (await later.reached("locked")).unlock(keys[2] ?? "")).toBe("unlocked");
  const all = (await later.reached("ready")).conversations;
  await viewUntil(all, room, "every era with the current key alone", hasAll([...ERA(1), ...ERA(2), ...ERA(3)]), 60_000);
}, 600_000);

test("deleting the history removes every old backup, even with the archive emptied; the current one stays", async () => {
  const server = createChatServer({ origin: SYNAPSE, fetch, sign: createTicketSigner(API_KEY) });
  // A stolen token emptied the archive straight at Synapse (the edge refuses it): the versions still go, by number.
  const archive = `${SYNAPSE}/_matrix/client/v3/user/${encodeURIComponent(alice.userId)}/account_data/sh.unset.chat.archived_vaults`;
  const emptied = await fetch(archive, {
    method: "PUT",
    headers: { authorization: `Bearer ${current.token}`, "content-type": "application/json" },
    body: JSON.stringify({ vaults: [] }),
  });
  expect(emptied.status).toBe(200);
  expect(await server.deleteHistory(alice.localpart as Localpart)).toBe(true);
  for (const version of versions.slice(0, 2))
    expect((await api(current.token, `/room_keys/version/${version}`)).status).toBe(404);
  expect((await api(current.token, "/room_keys/version")).body.version).toBe(versions[2]);
  const fresh = await browser(alice);
  expect(await (await fresh.reached("locked")).unlock(keys[2] ?? "")).toBe("unlocked");
  const ready = await fresh.reached("ready");
  expect(await ready.oldKey(keys[0] ?? "")).toBe("wrong_key");
  // Run again with nothing left, it is still done.
  expect(await server.deleteHistory(alice.localpart as Localpart)).toBe(true);
}, 300_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
