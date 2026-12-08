// Reactions, replies and deleting a message, headless against Synapse from the root compose.yaml's `chat` profile
// (deploy/services/synapse/README.md, "Run it"), on the page's own matrix/ adapter and matrix-js-sdk's real Rust crypto,
// its store in memory as in two-members.test.ts. The policy takes a reaction only once both people have joined and
// only with one of the eight quick keys; a reply is Megolm with its pointer in the clear; a redaction only of the
// sender's own message or reaction. Needs SYNAPSE_URL; it fails, not skips, without it. Not part of `bun run check`.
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
const THUMBS = "\u{1F44D}";

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request and room key at these levels.
console.debug = console.info = () => undefined;

const chats: Chat[] = [];
afterAll(() => {
  for (const chat of chats) chat.stop();
});

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

/** A new member's first browser, set up with a generated recovery key; its conversations and its access token. */
async function member() {
  const localpart = newLocalpart();
  const userId = `@${localpart}:${SERVER}`;
  const signedIn = await ticketSignIn(SYNAPSE, localpart, newDeviceId());
  let state: ChatState = { kind: "signing_in" };
  const chat = await openChat(
    {
      accessToken: signedIn.token,
      userId,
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
        archive: () => doorArchive(SYNAPSE, localpart),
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
      seen: () => true,
    },
    (session, baseUrl, own) => {
      const made = chatClient(session, baseUrl, own);
      watchMatrix(made);
      const init = made.initRustCrypto.bind(made);
      made.initRustCrypto = (options) => init({ ...options, useIndexedDB: false });
      return made;
    },
  );
  chats.push(chat);
  const reached = <K extends ChatState["kind"]>(kind: K) =>
    until(
      `${userId} reaches ${kind}`,
      () => {
        if (state.kind === "error") throw new Error(`${userId}: error ${state.code}`);
        return state.kind === kind ? (state as Extract<ChatState, { kind: K }>) : undefined;
      },
      60_000,
    );
  (await reached("save_key")).save();
  return { userId, token: signedIn.token, conversations: (await reached("ready")).conversations };
}

async function viewUntil(
  conversations: Conversations,
  id: ConversationId,
  what: string,
  done: (v: ConversationView) => boolean,
) {
  let match: ConversationView | undefined;
  const stop = conversations.watch(id, (view) => {
    if (view !== null && match === undefined && done(view)) match = view;
  });
  try {
    return await until(what, () => match);
  } finally {
    stop();
  }
}

/** A reaction sent straight to Synapse, around the page's checks: the HTTP status it answers. */
async function rawReaction(token: string, room: string, to: string, key: string) {
  const path = `/_matrix/client/v3/rooms/${encodeURIComponent(room)}/send/m.reaction/raw${Date.now()}`;
  const res = await fetch(`${SYNAPSE}${path}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ "m.relates_to": { rel_type: "m.annotation", event_id: to, key } }),
  });
  return res.status;
}

test("react, take it back, reply and delete; a reaction before the accept or outside the eight is refused", async () => {
  const alice = await member();
  const bob = await member();
  const id = await alice.conversations.start(bob.userId, "hello");
  if (id === null) throw new Error("start returned null");
  const intro = await viewUntil(alice.conversations, id, "A's intro is sent", (v) =>
    v.messages.some((m) => m.kind === "text" && m.delivery === "sent"),
  );
  const introId = intro.messages[0]?.id ?? "";

  // Before the accept: the page will not react, and Synapse refuses it sent anyway.
  expect(await alice.conversations.react(id, introId, THUMBS)).toBe(false);
  expect(await rawReaction(alice.token, id, introId, THUMBS)).toBe(403);

  await until("B sees the request", () => bob.conversations.accept(id).then((ok) => ok || undefined));
  await viewUntil(alice.conversations, id, "A can write", (v) => v.composer === "on");
  expect(await alice.conversations.send(id, "first")).toBe(true);
  const seen = await viewUntil(
    bob.conversations,
    id,
    "B reads A's message",
    (v) => v.composer === "on" && v.messages.some((m) => m.kind === "text" && m.text === "first"),
  );
  const first = seen.messages.find((m) => m.kind === "text" && m.text === "first")?.id ?? "";

  expect(await bob.conversations.react(id, first, THUMBS)).toBe(true);
  await viewUntil(alice.conversations, id, "A sees B's reaction", (v) =>
    v.messages.some((m) => m.id === first && m.reactions[0]?.key === THUMBS && m.reactions[0].others[0] === bob.userId),
  );
  await viewUntil(bob.conversations, id, "B sees their own reaction", (v) =>
    v.messages.some((m) => m.id === first && m.reactions[0]?.mine === true),
  );
  expect(await bob.conversations.react(id, first, THUMBS)).toBe(true);
  await viewUntil(alice.conversations, id, "B's reaction is taken back", (v) =>
    v.messages.some((m) => m.id === first && m.reactions.length === 0),
  );

  expect(await rawReaction(bob.token, id, first, "\u{1F600}")).toBe(403);

  expect(await bob.conversations.send(id, "an answer", first)).toBe(true);
  await viewUntil(alice.conversations, id, "A reads B's reply to the first message", (v) =>
    v.messages.some((m) => m.kind === "text" && m.text === "an answer" && m.replyTo === first),
  );

  expect(await bob.conversations.remove(id, first)).toBe(false);
  expect(await alice.conversations.remove(id, first)).toBe(true);
  await viewUntil(bob.conversations, id, "B sees the message deleted", (v) =>
    v.messages.some((m) => m.id === first && m.kind === "deleted"),
  );
}, 180_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
