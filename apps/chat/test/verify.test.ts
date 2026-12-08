// Verifying a partner, as Element does, headless against Synapse from the root compose.yaml's `chat` profile
// (deploy/services/synapse/README.md, "Run it"), on the page's own matrix/ adapter and matrix-js-sdk's real Rust crypto,
// its store in memory as in two-members.test.ts. Alice asks bob from their conversation; he accepts; both see the same
// 7 emoji and numbers and confirm; each then sees the other verified. The verification events go Megolm-encrypted
// (matrix/verification.ts): the server refuses any other. Then bob loses everything and resets his identity
// (`org.unset.force_reset`, as lost-everything.test.ts): alice gets the stronger warning, and her sending is held until
// she withdraws the verification, which accepts the new identity unverified. Needs SYNAPSE_URL; it fails, not skips, without it. Not
// part of `bun run check`.
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  doorArchive,
  forceResetEnvelope,
  newDeviceId,
  newLocalpart,
  signIn as ticketSignIn,
} from "../../chat-server-policy/test/ticket.ts";
import type { ChatState } from "../src/core/chat.ts";
import type { ConversationId, Conversations, ConversationView, Verification } from "../src/core/conversations.ts";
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
  return { token: signedIn.token, client, chat, reached };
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

/** Until the conversation's verification reaches `kind`. */
const verificationAt = async <K extends Verification["kind"]>(
  conversations: Conversations,
  id: ConversationId,
  kind: K,
  who: string,
) =>
  (await viewUntil(conversations, id, `${who}: verification ${kind}`, (v) => v.verification?.kind === kind, 60_000))
    .verification as Extract<Verification, { kind: K }>;

const listed = (conversations: Conversations, id: ConversationId) =>
  new Promise<boolean | undefined>((resolve) => {
    const stop = conversations.watchList((list) => {
      resolve(list.find((c) => c.id === id)?.verified);
      queueMicrotask(stop);
    });
  });

let alice: Member;
let bob: Member;
let aliceChat: Conversations;
let bobChat: Conversations;
let room: ConversationId;
/** Every in-room verification event sent in the clear: none, since the server refuses them and the page encrypts. */
const plainVerification: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (init?.method === "PUT" && /\/send\/(m\.key\.verification\.|m\.room\.message\/)/u.test(url))
    plainVerification.push(url);
  return realFetch(input, init);
}, realFetch);

beforeAll(async () => {
  [alice, bob] = [newMember(), newMember()];
  const [a, b] = [await browser(alice), await browser(bob)];
  [{ conversations: aliceChat }, { conversations: bobChat }] = await Promise.all([setUp(a), setUp(b)]);
  const id = await aliceChat.start(bob.userId);
  if (id === null) throw new Error("start returned null");
  room = id;
  await until("bob sees the request", async () => ((await listed(bobChat, room)) === undefined ? undefined : true));
  expect(await bobChat.accept(room)).toBe(true);
  await viewUntil(aliceChat, room, "alice's composer is on", (v) => v.composer === "on");
}, 180_000);

test("alice and bob compare the same emoji and numbers, confirm, and each sees the other verified", async () => {
  expect((await viewUntil(aliceChat, room, "alice sees bob unverified", () => true)).conversation.verified).toBe(false);
  expect(await aliceChat.verify(room)).toBe(true);
  void (await verificationAt(bobChat, room, "incoming", "bob")).accept();
  const [mine, theirs] = await Promise.all([
    verificationAt(aliceChat, room, "compare", "alice"),
    verificationAt(bobChat, room, "compare", "bob"),
  ]);
  expect(mine.emoji).toHaveLength(7);
  expect(mine.emoji).toEqual(theirs.emoji);
  expect(mine.decimal).toEqual(theirs.decimal);
  void mine.match();
  await verificationAt(aliceChat, room, "confirmed", "alice");
  void theirs.match();
  await Promise.all([verificationAt(aliceChat, room, "done", "alice"), verificationAt(bobChat, room, "done", "bob")]);
  await viewUntil(aliceChat, room, "alice sees bob verified", (v) => v.conversation.verified && v.composer === "on");
  await viewUntil(bobChat, room, "bob sees alice verified", (v) => v.conversation.verified);
  expect(await listed(aliceChat, room)).toBe(true);
  expect(plainVerification).toEqual([]);
}, 180_000);

test("bob resets his identity: alice gets the strong warning and her send is held until she withdraws the verification", async () => {
  const lost = await browser(bob, await forceResetEnvelope(bob.localpart));
  (await lost.reached("lost_confirm")).reset();
  await setUp(lost);

  const warned = await viewUntil(aliceChat, room, "alice is warned", (v) => v.composer === "verified_changed", 60_000);
  expect(warned.conversation.verified).toBe(false);
  expect(await aliceChat.send(room, "to the new identity")).toBe(false);
  expect(await aliceChat.acceptKey(room)).toBe(false);
  expect(await aliceChat.verify(room)).toBe(false);

  expect(await aliceChat.withdrawVerification(room)).toBe(true);
  // Withdrawing is the member's explicit acceptance of the new, unverified identity (matrix-sdk-crypto 0.19.1
  // withdraw_verification also pins it): the composer is on, and bob can be verified again.
  await viewUntil(
    aliceChat,
    room,
    "alice's composer is on again",
    (v) => v.composer === "on" && !v.conversation.verified,
  );
  expect(await aliceChat.send(room, "after withdrawing")).toBe(true);
}, 300_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
