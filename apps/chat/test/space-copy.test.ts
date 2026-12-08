// The encrypted key copy in the member's own atproto space, headless against Synapse as two-members.test.ts runs: the
// page's own matrix/ adapter on the real Rust crypto, with the door and the space as a stand-in that keeps the file in
// memory (the API's way to the PDS is apps/api space-repo.ts, tested there and against a local PDS). Alice and bob
// talk; alice gets a new recovery key, which copies her keys at once; then the chat server loses every key backup of
// hers. A fresh browser of alice's unlocks with the new key and reads nothing old, until "Restore from my space" with
// that key opens the copy. Needs SYNAPSE_URL; it fails, not skips, without it. Not part of `bun run check`.
import { afterAll, expect, test } from "bun:test";
import {
  doorArchive,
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
const chats: Chat[] = [];
afterAll(() => {
  for (const chat of chats) chat.stop();
});

const newMember = (): Member => {
  const localpart = newLocalpart();
  return { localpart, userId: `@${localpart}:${SERVER}` };
};

/** What alice's space holds, and how often her pages wrote it. */
const space = {
  file: null as Uint8Array | null,
  savedAt: null as number | null,
  keyCount: null as number | null,
  saves: 0,
};

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

/** A new browser for `member`; alice's door also keeps her key copy in `space`. */
async function browser(member: Member, withSpace: boolean) {
  const signedIn = await ticketSignIn(SYNAPSE, member.localpart, newDeviceId());
  let state: ChatState = { kind: "signing_in" };
  let token = "";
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
        ...(withSpace
          ? {
              spaceCopy: {
                status: () => Promise.resolve({ writable: true, savedAt: space.savedAt, keyCount: space.keyCount }),
                save: (file: Uint8Array, keyCount: number) => {
                  Object.assign(space, { file, keyCount, savedAt: Date.now(), saves: space.saves + 1 });
                  return Promise.resolve(true);
                },
                read: () => Promise.resolve(space.file),
              },
            }
          : {}),
      },
      openWith: null,
      seen: () => true,
    },
    (session, baseUrl, own) => {
      const made = chatClient(session, baseUrl, own);
      watchMatrix(made);
      const init = made.initRustCrypto.bind(made);
      made.initRustCrypto = (options) => init({ ...options, useIndexedDB: false });
      token = session.accessToken;
      return made;
    },
  );
  chats.push(chat);
  const reached = <K extends ChatState["kind"]>(kind: K, ms = STEP_MS) =>
    until(
      `${signedIn.deviceId} reaches ${kind}`,
      () => {
        if (state.kind === "error") throw new Error(`${signedIn.deviceId}: error ${state.code}`);
        return state.kind === kind ? (state as Extract<ChatState, { kind: K }>) : undefined;
      },
      ms,
    );
  return { token, reached, state: () => state };
}

async function setUp(device: Awaited<ReturnType<typeof browser>>) {
  const shown = await device.reached("save_key");
  shown.save();
  return { key: shown.key, conversations: (await device.reached("ready", 60_000)).conversations };
}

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

async function synapse(token: string, method: string, path: string) {
  const res = await fetch(`${SYNAPSE}/_matrix/client/v3${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const OLD = ["sent before the copy", "answered before the copy"];

test("a key copy in the member's space brings back history the chat server's backup lost", async () => {
  const [alice, bob] = [newMember(), newMember()];
  const a = await browser(alice, true);
  const b = await browser(bob, false);
  const [{ conversations: aliceChat }, { conversations: bobChat }] = await Promise.all([setUp(a), setUp(b)]);
  // Setup copied at once, before there was anything to read.
  await until("the copy after setup", () => (space.saves === 1 ? true : undefined));

  const room = await aliceChat.start(bob.userId);
  if (room === null) throw new Error("start returned null");
  let seen: true | undefined;
  const stop = bobChat.watchList((list) => (seen ||= list.some((c) => c.id === room) || undefined));
  await until("bob sees the request", () => seen).finally(stop);
  expect(await bobChat.accept(room)).toBe(true);
  await viewUntil(aliceChat, room, "alice's composer is on", (v) => v.composer === "on");
  expect(await aliceChat.send(room, OLD[0] ?? "")).toBe(true);
  await viewUntil(bobChat, room, "bob reads it", hasAll([OLD[0] ?? ""]));
  expect(await bobChat.send(room, OLD[1] ?? "")).toBe(true);
  await viewUntil(aliceChat, room, "alice reads both", hasAll(OLD));

  // "Get a new recovery key": the new key copies the keys this browser holds at once, the hour notwithstanding.
  (await a.reached("ready")).newKey();
  const shown = await a.reached("save_key");
  shown.save();
  await a.reached("ready", 60_000);
  await until("the copy after the new key", () => (space.saves === 2 ? true : undefined));
  const key = shown.key;

  // The chat server loses every backup of alice's: the current one's keys and the archived version.
  const versions = new Set<string>();
  for (let v = 1; v <= 10; v += 1)
    if ((await synapse(a.token, "GET", `/room_keys/version/${v}`)).status === 200) versions.add(String(v));
  expect(versions.size).toBeGreaterThan(0);
  for (const version of versions) {
    expect((await synapse(a.token, "DELETE", `/room_keys/keys?version=${version}`)).status).toBe(200);
  }

  // A fresh browser with the new key reads nothing old: no backup holds it.
  const fresh = await browser(alice, true);
  expect(await (await fresh.reached("locked")).unlock(key)).toBe("unlocked");
  const ready = await fresh.reached("ready");
  await viewUntil(ready.conversations, room, "the old messages show, still locked", (v) => v.messages.length >= 2);
  await Bun.sleep(3_000);
  await viewUntil(ready.conversations, room, "still locked", (v) => texts(v).every((t) => !OLD.includes(t)));
  // Its ready page saw a copy made within the hour, so it wrote none.
  expect(space.saves).toBe(2);

  const restore = (await fresh.reached("ready")).fromSpace;
  if (restore === undefined) throw new Error("no Restore from my space");
  expect(await restore("EsTc LW2K PGiF wKEo")).toBe("wrong_key");
  expect(await restore(key)).toBe("unlocked");
  await viewUntil(ready.conversations, room, "the old messages read again", hasAll(OLD), 60_000);
}, 600_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
