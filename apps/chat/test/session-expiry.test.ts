// A chat session that reaches Synapse's session_lifetime comes back on the same device: the page's own matrix/ adapter
// (openChat) on matrix-js-sdk's real Rust crypto, against the 90-second Synapse of
// apps/chat-server-policy/test/compose.yaml (SYNAPSE_EXPIRY_URL). Both members set up and talk, both sessions end,
// both sign in again with their device ids, as the door's redeem does for a browser it knows, and each reads the
// messages from before and after. Not part of `bun run check`.
//
// Bun has no IndexedDB, so the crypto store is the client's memory: the test keeps the client's crypto alive when the
// page stops the client (stopClient frees it otherwise) and hands the second openChat the same client with its new
// token, where the page reopens the same store from IndexedDB with the same lock key.
import { afterAll, expect, test } from "bun:test";
import { newDeviceId, newLocalpart, signIn as ticketSignIn } from "../../chat-server-policy/test/ticket.ts";
import type { ChatSession, ChatState } from "../src/core/chat.ts";
import type { ConversationId, Conversations, ConversationView } from "../src/core/conversations.ts";
import { type Chat, chatClient, openChat } from "../src/matrix/client.ts";
import { refusedCalls, watchMatrix } from "./matrix-calls.ts";

const SYNAPSE = process.env.SYNAPSE_EXPIRY_URL ?? "";
if (SYNAPSE === "") throw new Error("session-expiry.test.ts needs SYNAPSE_EXPIRY_URL (chat-server-policy/test)");
const STEP_MS = 30_000;

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request and room key at these levels.
console.debug = console.info = () => undefined;

type Client = ReturnType<typeof chatClient>;
type Browser = {
  readonly localpart: string;
  readonly userId: string;
  readonly deviceId: string;
  client?: Client;
  chat?: Chat;
  state: ChatState;
  signedOut: boolean;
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

const browsers: Browser[] = [];
afterAll(() => {
  for (const browser of browsers) browser.chat?.stop();
});

/** Signs the browser's device in with a ticket and opens the page's chat on it: a new client the first time, the same
 * client (and so the same crypto store) after its session ended. */
async function open(browser: Browser): Promise<void> {
  const signedIn = await ticketSignIn(SYNAPSE, browser.localpart, browser.deviceId);
  expect(signedIn.deviceId).toBe(browser.deviceId);
  const session: ChatSession = {
    accessToken: signedIn.token,
    userId: browser.userId,
    deviceId: browser.deviceId,
    expiresAtMs: Date.now() + (signedIn.expiresInMs ?? 0),
    storageKey: new Uint8Array(32).fill(7),
    newDevice: browser.client === undefined,
  };
  browser.state = { kind: "signing_in" };
  browser.signedOut = false;
  browser.chat = await openChat(
    session,
    {
      baseUrl: SYNAPSE,
      takenOver: new AbortController().signal,
      onState: (next) => (browser.state = next),
      onSignedOut: () => (browser.signedOut = true),
      door: {
        claim: () => Promise.resolve("claimed"),
        release: () => Promise.resolve(),
        interrupted: () => Promise.resolve(),
        archive: () => Promise.resolve(true),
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
    (...args) => {
      if (browser.client !== undefined) {
        browser.client.setAccessToken(session.accessToken);
        return browser.client;
      }
      const made = chatClient(...args);
      watchMatrix(made);
      const init = made.initRustCrypto.bind(made);
      made.initRustCrypto = (options) => init({ ...options, useIndexedDB: false });
      const stop = made.stopClient.bind(made);
      made.stopClient = () => {
        const kept: unknown = Reflect.get(made, "cryptoBackend");
        Reflect.set(made, "cryptoBackend", undefined);
        stop();
        Reflect.set(made, "cryptoBackend", kept);
      };
      browser.client = made;
      return made;
    },
  );
}

const stateOf = <K extends ChatState["kind"]>(browser: Browser, kind: K) =>
  until(`${browser.deviceId} reaches ${kind}`, () => {
    const state = browser.state;
    if (state.kind === "error") throw new Error(`${browser.deviceId}: error ${state.code}`);
    return state.kind === kind ? (state as Extract<ChatState, { kind: K }>) : undefined;
  });

const texts = (view: ConversationView) => view.messages.flatMap((m) => (m.kind === "text" ? [m.text] : []));
async function reads(conversations: Conversations, id: ConversationId, wanted: string[]) {
  let seen: string[] = [];
  const stop = conversations.watch(id, (view) => {
    if (view !== null) seen = texts(view);
  });
  try {
    await until(`reads ${wanted.join(", ")}`, () => wanted.every((t) => seen.includes(t)) || undefined);
  } finally {
    stop();
  }
}

test("after session_lifetime both members sign in again on the same devices and read the old and the new messages", async () => {
  const member = (): Browser => {
    const localpart = newLocalpart();
    return {
      localpart,
      userId: `@${localpart}:unset.test`,
      deviceId: newDeviceId(),
      state: { kind: "signing_in" },
      signedOut: false,
    };
  };
  const [a, b] = [member(), member()];
  browsers.push(a, b);
  await Promise.all([open(a), open(b)]);
  const [aShown, bShown] = await Promise.all([stateOf(a, "save_key"), stateOf(b, "save_key")]);
  aShown.save();
  bShown.save();
  const aChat = (await stateOf(a, "ready")).conversations;
  const bChat = (await stateOf(b, "ready")).conversations;

  const room = await aChat.start(b.userId);
  if (room === null) throw new Error("start returned null");
  await until("B sees the request", async () => (await bChat.accept(room)) || undefined);
  await until("A may send", async () => (await aChat.send(room, "before the session ended")) || undefined);
  await reads(bChat, room, ["before the session ended"]);

  // Both sessions reach session_lifetime; the page hears it as a sign-out.
  await until("both sessions end", () => (a.signedOut && b.signedOut) || undefined, 120_000);

  await Promise.all([open(a), open(b)]);
  // The same cross-signed device, so no recovery key is asked: straight to ready.
  const aAgain = (await stateOf(a, "ready")).conversations;
  const bAgain = (await stateOf(b, "ready")).conversations;
  const status = await b.client?.getCrypto()?.getDeviceVerificationStatus(b.userId, b.deviceId);
  expect(status?.crossSigningVerified).toBe(true);
  expect(await aAgain.send(room, "after the session ended")).toBe(true);
  await reads(bAgain, room, ["before the session ended", "after the session ended"]);
}, 300_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
