// The passkey unlock end to end, headless: the real door (apps/chat-door createDoor on its Postgres store, signing in on
// Synapse with the ticket login), the page's core/ (redeem, the passkey sign-in, wrap and unwrap, add and forget) and
// its matrix/ adapter (openChat on real Rust crypto), against Synapse from the root compose.yaml's `chat` profile. The
// one stand-in is at the WebAuthn boundary: a software passkey with a PRF (apps/chat-door test/authenticator.ts) in
// place of navigator.credentials. The API is a stand-in too: it signs tickets with the root compose's local-only key,
// with gate `door` once the door has said the member has a chat passkey (its gate rules are apps/api's unit tests).
//
//   setup on B1, which adds passkey 1 -> B2 unlocks with passkey 1 alone -> B3 uses the recovery key instead and adds
//   passkey 2 -> B4 unlocks with passkey 2 -> a reset on B1 makes a new key: the old passkeys go, passkey 3 is added,
//   passkey 1 opens nothing and passkey 3 unlocks B5.
//
// Needs SYNAPSE_URL and the door's Postgres (PGHOST, PGPORT, PGUSER, PGPASSWORD); fails, not skips, without them. Not
// part of `bun run check`.
import { afterAll, expect, test } from "bun:test";
import { softPasskey } from "../../chat-door/test/authenticator.ts";
import { startDoorDatabase, testSealer } from "../../chat-door/test/postgres.ts";
import { createDoor, createLogger, STATE_COOKIE } from "../../chat-door/src/routes.ts";
import { createStore } from "../../chat-door/src/store.ts";
import { createSignIn } from "../../chat-door/src/upstream.ts";
import { DOOR_KEY, newLocalpart, signInTicket } from "../../chat-server-policy/test/ticket.ts";
import type { ChatState } from "../src/core/chat.ts";
import {
  claimSetup,
  type Fetch,
  forgetPasskeys,
  keepPasskey,
  redeem,
  releaseSetup,
  signInPasskeys,
} from "../src/core/door.ts";
import {
  type AddOutcome,
  addPasskey,
  type Authenticator,
  type PasskeyAnswer,
  passkeySignIn,
  ticketGate,
  toBase64url,
  unlockWith,
  unwrapKey,
} from "../src/core/passkey-unlock.ts";
import { type Chat, chatClient, openChat } from "../src/matrix/client.ts";
import { refusedCalls, watchMatrix } from "./matrix-calls.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("passkey-unlock.test.ts needs SYNAPSE_URL: see deploy/services/synapse/README.md");
const SERVER = process.env.SERVER_NAME ?? "unset.test";
const ORIGIN = "https://chat.unset.test";
const PAGE = { origin: ORIGIN, rpId: "chat.unset.test" };
/** The root compose's local-only API ticket key, public half (chat_ticket_public_key). */
const API_PUBLIC = "iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w";
const STEP_MS = 30_000;

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request and room key at these levels.
console.debug = console.info = () => undefined;

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
}

const db = await startDoorDatabase();
const store = createStore(db.pool, testSealer());
const chats: Chat[] = [];
afterAll(async () => {
  for (const chat of chats) chat.stop();
  await db.stop();
});

/** The API's app.chat_account.door_passkey, as the door tells it. */
const hasPasskey = new Map<string, boolean>();
/** Every body a page posted to the door: the recovery key and a PRF output must be in none. */
const posted: string[] = [];
const door = createDoor({
  origin: ORIGIN,
  webOrigin: "https://unset.test",
  serverName: SERVER,
  notifyUrl: "http://10.250.38.19:8090/_matrix/push/v1/notify",
  page: { html: "", files: new Map() },
  apiKeys: new Map([
    ["api", await crypto.subtle.importKey("raw", Buffer.from(API_PUBLIC, "base64url"), "Ed25519", false, ["verify"])],
  ]),
  ...store,
  chat: { ...createSignIn({ origin: SYNAPSE, key: DOOR_KEY }), endDevice: () => Promise.resolve(true) },
  lookups: {
    contact: () => Promise.resolve(null),
    name: () => Promise.resolve(null),
    endDevice: () => Promise.resolve(true),
    passkeys: (viewer, has) => Promise.resolve(Boolean(hasPasskey.set(viewer.did, has))),
    setup: () => Promise.resolve(true),
    deleteMedia: () => Promise.resolve("unavailable"),
    block: () => Promise.resolve("unavailable"),
    report: () => Promise.resolve("unavailable"),
    spaceCopyStatus: () => Promise.resolve(null),
    saveSpaceCopy: () => Promise.resolve(false),
    readSpaceCopy: () => Promise.resolve("unavailable"),
    verifyPasskey: () => Promise.resolve(null),
  },
  rp: { origin: PAGE.origin, rpId: PAGE.rpId },
  random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
  now: () => new Date(),
  log: createLogger({ service: "chat-door", commit: "0".repeat(40), env: "test", write: () => undefined }),
});

const asAuthenticator = (key: ReturnType<typeof softPasskey>): Authenticator => ({
  get: (challenge, salt) => Promise.resolve(key.get(PAGE, toBase64url(challenge), salt)),
  create: (challenge, _user, salt) => Promise.resolve(key.create(PAGE, toBase64url(challenge), salt)),
});

/** One browser: its door cookies, and the page's fetch to the door. */
function newBrowser() {
  const jar = new Map<string, string>();
  const keep = (response: Response) => {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";")[0] ?? "";
      const name = pair.slice(0, pair.indexOf("="));
      if (/max-age=0/i.test(line)) jar.delete(name);
      else jar.set(name, pair.slice(name.length + 1));
    }
    return response;
  };
  const headers = () => ({
    origin: ORIGIN,
    cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
  });
  const fetchFn: Fetch = async (path, init) => {
    posted.push(init.body as string);
    const request = new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { ...headers(), "content-type": "application/json" },
      body: init.body as string,
    });
    return keep(await door.handle(request));
  };
  /** The hop's first half: GET /sign-in sets the one-time value the ticket must name. */
  const hop = async () => {
    keep(await door.handle(new Request(`${ORIGIN}/sign-in?return=/`, { headers: headers() })));
    return jar.get(STATE_COOKIE) ?? "";
  };
  let client: ReturnType<typeof chatClient> | undefined;
  /** The SDK client, kept across a reopen with its in-memory store (Bun has no IndexedDB; session-expiry.test.ts). */
  const makeClient: typeof chatClient = (...args) => {
    if (client !== undefined) {
      client.setAccessToken(args[0].accessToken);
      // The new page's key holder: the SDK reads the callbacks from this one object.
      Object.assign(client.cryptoCallbacks, args[2]);
      return client;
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
    client = made;
    return made;
  };
  return { fetchFn, hop, makeClient };
}
type Browser = ReturnType<typeof newBrowser>;

type Member = { readonly did: string; readonly localpart: string };

/**
 * The page's sign-in as boot.ts runs it: a ticket from the API stand-in, the chat passkey first when its gate is
 * `door`, then the redeem. `stepUp`: the member chose their recovery key, so the ticket is a step-up one.
 */
async function signIn(browser: Browser, member: Member, passkey?: ReturnType<typeof softPasskey>, stepUp = false) {
  const state = await browser.hop();
  const gate = !stepUp && hasPasskey.get(member.did) === true ? "door" : "passkey";
  const ticket = await signInTicket(member.localpart, { did: member.did, state, gate });
  const read = ticketGate(ticket);
  let answer: PasskeyAnswer | null = null;
  const listed = read?.gate === "door" ? await signInPasskeys(browser.fetchFn, ticket) : null;
  if (read?.gate === "door" && passkey !== undefined)
    answer = await passkeySignIn(asAuthenticator(passkey), read.jti, listed?.credentials ?? []);
  const redeemed = await redeem(browser.fetchFn, ticket, false, answer?.response);
  return { redeemed, answer, listed };
}

/** openChat on the redeemed session, with boot.ts's unlock by the unwrapped key and its offer after a key. */
async function open(
  browser: Browser,
  signedIn: Awaited<ReturnType<typeof signIn>>,
  offer: { addWith?: ReturnType<typeof softPasskey>; outcome?: AddOutcome; keys: string[] },
) {
  const { redeemed, answer } = signedIn;
  if (redeemed.kind !== "signed_in") throw new Error(`redeem: ${redeemed.code}`);
  const { session, passkey } = redeemed;
  const unwrapped =
    answer?.prf != null && passkey.wrappedKey !== null
      ? await unwrapKey(answer.prf, answer.response.id, session.userId, passkey.wrappedKey)
      : null;
  let state: ChatState = { kind: "signing_in" };
  const fed = unlockWith(unwrapped, (next) => (state = next));
  const chat = await openChat(
    session,
    {
      baseUrl: SYNAPSE,
      takenOver: new AbortController().signal,
      onState: (next) => fed.onState(next),
      onSignedOut: () => undefined,
      door: {
        claim: (takeOver) => claimSetup(browser.fetchFn, session.deviceId, takeOver),
        release: (saved) => releaseSetup(browser.fetchFn, session.deviceId, saved),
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
      afterKey: async (key, made) => {
        if (made) await forgetPasskeys(browser.fetchFn, session.deviceId);
        if (fed.unlocking()) return;
        offer.keys.push(key);
        if (offer.addWith === undefined) return;
        const keep = (response: PasskeyAnswer["response"], wrapped: string | null) =>
          keepPasskey(browser.fetchFn, session.deviceId, response, wrapped);
        offer.outcome = await addPasskey(asAuthenticator(offer.addWith), keep, passkey.challenge, session.userId, key);
      },
    },
    browser.makeClient,
  );
  chats.push(chat);
  const at = <K extends ChatState["kind"]>(kind: K) =>
    until(`${session.deviceId} reaches ${kind}`, () => {
      const now = state;
      if (now.kind === "error") throw new Error(`${session.deviceId}: error ${now.code}`);
      return now.kind === kind ? (now as Extract<ChatState, { kind: K }>) : undefined;
    });
  return { chat, session, unwrapped, at };
}

test("a new browser unlocks with the chat passkey alone; the recovery key stays the fallback; a reset forgets the old passkeys", async () => {
  const member: Member = {
    did: `did:plc:${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => "abcdefghijklmnopqrstuvwxyz234567"[b % 32]).join("")}`,
    localpart: newLocalpart(),
  };
  const handle = new TextEncoder().encode(member.localpart);
  const [p1, p2, p3] = [softPasskey(handle), softPasskey(handle), softPasskey(handle)];

  // B1, setup: the step-up ticket, the key shown and saved, then passkey 1 added with the key wrapped for it.
  const b1 = newBrowser();
  const setup = { addWith: p1, keys: [] as string[] } as { addWith: typeof p1; outcome?: AddOutcome; keys: string[] };
  const first = await open(b1, await signIn(b1, member), setup);
  const shown = await first.at("save_key");
  const recoveryKey = shown.key;
  shown.save();
  await first.at("ready");
  expect([setup.keys, setup.outcome, hasPasskey.get(member.did)]).toEqual([[recoveryKey], "added", true]);
  const kept = await store.passkeys.find(p1.id);
  expect(kept?.wrappedKey).not.toBeNull();
  expect(Buffer.from(kept?.wrappedKey ?? []).toString()).not.toContain(recoveryKey.slice(0, 9));

  // B2, a new browser: the door-gated ticket is refused without the passkey, and with it one prompt signs in and unlocks.
  const b2 = newBrowser();
  expect((await signIn(b2, member)).redeemed).toEqual({ kind: "refused", code: "passkey_refused" });
  const offers2 = { keys: [] as string[] };
  const second = await open(b2, await signIn(b2, member, p1), offers2);
  expect(second.unwrapped).toBe(recoveryKey);
  await second.at("ready");
  expect(offers2.keys).toEqual([]);

  // B3: "Use my recovery key instead" (a step-up ticket), the typed key, then passkey 2 added on this browser.
  const b3 = newBrowser();
  const fallback = { addWith: p2, keys: [] as string[] } as {
    addWith: typeof p2;
    outcome?: AddOutcome;
    keys: string[];
  };
  const third = await open(b3, await signIn(b3, member, undefined, true), fallback);
  const locked = await third.at("locked");
  expect(await locked.unlock(recoveryKey)).toBe("unlocked");
  await third.at("ready");
  expect([fallback.keys, fallback.outcome]).toEqual([[recoveryKey], "added"]);

  // B4: passkey 2 alone unlocks, and passkey 1's output cannot open passkey 2's copy.
  const b4 = newBrowser();
  const fourth = await open(b4, await signIn(b4, member, p2), { keys: [] });
  expect(fourth.unwrapped).toBe(recoveryKey);
  await fourth.at("ready");
  const copy2 = Buffer.from((await store.passkeys.find(p2.id))?.wrappedKey ?? []).toString("base64url");
  expect(await unwrapKey(p1.prf(new Uint8Array(32)), p2.id, first.session.userId, copy2)).toBeNull();

  // A reset: the vault's default key is gone, so B1 (which holds the signing keys) sets up again with a new key, as a
  // setup left unfinished does (matrix/recovery.ts phaseOf).
  first.chat.stop();
  const vault = `${SYNAPSE}/_matrix/client/v3/user/${encodeURIComponent(first.session.userId)}/account_data/m.secret_storage.default_key`;
  const reset = await fetch(vault, {
    method: "PUT",
    headers: { authorization: `Bearer ${first.session.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(reset.status).toBe(200);
  const again = { addWith: p3, keys: [] as string[] } as { addWith: typeof p3; outcome?: AddOutcome; keys: string[] };
  const reopened = await open(b1, await signIn(b1, member, p1), again);
  const newKey = (await reopened.at("save_key")).key;
  expect(newKey).not.toBe(recoveryKey);
  (await reopened.at("save_key")).save();
  await reopened.at("ready");
  expect([again.keys, again.outcome]).toEqual([[newKey], "added"]);
  // The old copies went with their passkeys; passkey 1 now opens nothing, and passkey 3 unlocks a new browser.
  expect([await store.passkeys.find(p1.id), await store.passkeys.find(p2.id)]).toEqual([null, null]);
  const b5 = newBrowser();
  // The prompt is offered passkey 3 alone, never the removed ones the authenticator still holds.
  const stale = await signIn(b5, member, p1);
  expect([stale.listed, stale.redeemed]).toEqual([
    { credentials: [p3.id], web: null },
    { kind: "refused", code: "passkey_refused" },
  ]);
  const fifth = await open(b5, await signIn(b5, member, p3), { keys: [] });
  expect(fifth.unwrapped).toBe(newKey);
  await fifth.at("ready");

  // Neither recovery key nor any PRF output ever reached the door.
  for (const key of [recoveryKey, newKey]) expect(posted.join("\n")).not.toContain(key.replace(/\s/g, "").slice(0, 12));
  for (const passkey of [p1, p2, p3]) {
    const output = toBase64url(
      passkey.prf(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("unset.cc chat recovery v1"))),
      ),
    );
    expect(posted.join("\n")).not.toContain(output);
  }
}, 300_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
