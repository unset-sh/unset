// A setup that loses its browser's data half-way, then "Start setup again", headless against Synapse from the root
// compose.yaml's `chat` profile (deploy/services/synapse/README.md, "Run it"), on the page's own matrix/ adapter and
// matrix-js-sdk's real Rust crypto, its store in memory as in two-members.test.ts. The door is a stand-in that always
// lets setup go ahead; the reset's envelope is the door's around a `reset` ticket, as resetAuth makes it. Needs
// SYNAPSE_URL; it fails, not skips, without it. Not part of `bun run check`.
import { afterAll, expect, test } from "bun:test";
import {
  doorArchive,
  doorEnvelope,
  forceResetEnvelope,
  newDeviceId,
  newLocalpart,
  signIn as ticketSignIn,
  signInTicket,
} from "../../chat-server-policy/test/ticket.ts";
import type { ChatState } from "../src/core/chat.ts";
import { type Chat, chatClient, openChat } from "../src/matrix/client.ts";
import { refusedCalls, watchMatrix } from "./matrix-calls.ts";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("SYNAPSE_URL is required: see deploy/services/synapse/README.md");
const SERVER = process.env.SERVER_NAME ?? "unset.test";
const STEP_MS = 30_000;

// eslint-disable-next-line no-console -- the SDK and the Rust crypto log every request at these levels.
console.debug = console.info = () => undefined;

/** While set, this token's vault writes fail (the SDK retries one): the browser is gone between identity and vault. */
let breakVault: string | undefined;
/** While set, this token's writes of the vault's secrets fail: the browser is gone after the vault's key was written. */
let breakSecrets: string | undefined;
const SECRET_WRITE = /\/account_data\/(m\.cross_signing\.|m\.megolm_backup\.v1)/;
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "");
  if (token !== undefined && token === breakVault && init?.method === "PUT" && url.includes("/account_data/")) {
    return Promise.reject(new TypeError("the browser went away"));
  }
  if (token !== undefined && token === breakSecrets && init?.method === "PUT" && SECRET_WRITE.test(url)) {
    return Promise.reject(new TypeError("the browser went away"));
  }
  return realFetch(input, init);
}, realFetch);

const chats: Chat[] = [];
afterAll(() => {
  for (const chat of chats) chat.stop();
  globalThis.fetch = realFetch;
});

/** A new browser for `localpart`, with nothing of an earlier one: a fresh device and an empty key store. */
async function browser(localpart: string, resetEnvelope: string | null = null, lostEnvelope: string | null = null) {
  const signedIn = await ticketSignIn(SYNAPSE, localpart, newDeviceId());
  const userId = `@${localpart}:${SERVER}`;
  let state: ChatState = { kind: "signing_in" };
  let restarts = 0;
  let lostHops = 0;
  let client: ReturnType<typeof chatClient> | undefined;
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
        restart: () => void restarts++,
        lost: () => void lostHops++,
        renew: () => undefined,
        pushKey: () => Promise.resolve(null),
        logOut: () => Promise.resolve(true),
        names: () => Promise.resolve(null),
        deleteMedia: () => Promise.resolve(true),
        block: () => Promise.resolve(false),
        report: () => Promise.resolve("failed"),
      },
      openWith: null,
      resetEnvelope,
      forceResetEnvelope: lostEnvelope,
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
  const keys = client.getCrypto();
  if (keys === undefined) throw new Error("no crypto");
  const reached = async <K extends ChatState["kind"]>(kind: K, ms = STEP_MS) => {
    const deadline = Date.now() + ms;
    while (state.kind !== kind) {
      if (Date.now() > deadline) throw new Error(`timed out reaching ${kind}, at ${state.kind}`);
      await Bun.sleep(50);
    }
    return state as Extract<ChatState, { kind: K }>;
  };
  /** The account's master key as the server has it. */
  const masterKey = async () => {
    const answer = await realFetch(`${SYNAPSE}/_matrix/client/v3/keys/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${signedIn.token}`, "content-type": "application/json" },
      body: JSON.stringify({ device_keys: { [userId]: [] } }),
    });
    const body = (await answer.json()) as { master_keys?: Record<string, { keys: Record<string, string> }> };
    return Object.values(body.master_keys?.[userId]?.keys ?? {})[0] ?? null;
  };
  return {
    token: signedIn.token,
    chat,
    crypto: keys,
    reached,
    masterKey,
    restarts: () => restarts,
    lostHops: () => lostHops,
  };
}

test("a setup that lost its browser's data half-way starts again from scratch, and a finished one never resets", async () => {
  const localpart = newLocalpart();

  // The first browser uploads the identity at "I've saved my recovery key", then is gone before the vault.
  const first = await browser(localpart);
  const shown = await first.reached("save_key");
  breakVault = first.token;
  shown.save();
  // The SDK retries a failed account data write 4 times, 2 + 4 + 8 + 16 s apart (http-api retryNetworkOperation).
  await first.reached("error", 60_000);
  breakVault = undefined;
  const halfMade = await first.masterKey();
  expect(halfMade).not.toBeNull();
  first.chat.stop();

  // A browser with none of its data: interrupted, and offered a restart, which hops for the reset ticket.
  const lost = await browser(localpart);
  const offered = await lost.reached("interrupted");
  expect(offered.restart).toBeDefined();
  offered.restart?.();
  expect(lost.restarts()).toBe(1);
  lost.chat.stop();

  // Back from the hop with the door's envelope: a click replaces the identity, then setup runs with a fresh key.
  const resetTicket = async () => doorEnvelope(await signInTicket(localpart, { gate: "reset" }));
  const again = await browser(localpart, await resetTicket());
  const confirmed = await again.reached("interrupted");
  expect(confirmed.confirmed).toBe(true);
  expect(await again.masterKey()).toBe(halfMade);
  confirmed.restart?.();
  const fresh = await again.reached("save_key");
  expect(fresh.key).not.toBe(shown.key);
  fresh.save();
  await again.reached("ready");
  const restarted = await again.masterKey();
  expect(restarted).not.toBeNull();
  expect(restarted).not.toBe(halfMade);
  expect(await again.crypto.isCrossSigningReady()).toBe(true);
  expect(await again.crypto.isSecretStorageReady()).toBe(true);
  expect(await again.crypto.getActiveSessionBackupVersion()).not.toBeNull();

  // With a vault and a backup on the server, even a browser holding a reset envelope only unlocks.
  const later = await browser(localpart, await resetTicket());
  await later.reached("locked");
  expect(await later.crypto.userHasCrossSigningKeys(`@${localpart}:${SERVER}`, true)).toBe(true);
  expect((await later.crypto.getUserVerificationStatus(`@${localpart}:${SERVER}`)).wasCrossSigningVerified()).toBe(
    false,
  );
  // The identity the restart made is still the account's.
  expect(await later.masterKey()).toBe(restarted);
}, 180_000);

test("a setup that stopped after its vault key was written starts over through the lost-everything reset", async () => {
  const localpart = newLocalpart();

  // The first browser writes the identity and the vault's key, then is gone before the vault's secrets.
  const first = await browser(localpart);
  const shown = await first.reached("save_key");
  breakSecrets = first.token;
  shown.save();
  await first.reached("error", 60_000);
  breakSecrets = undefined;
  const halfMade = await first.masterKey();
  expect(halfMade).not.toBeNull();
  first.chat.stop();

  // Part of a vault exists, so "Start setup again" is not offered; "Start over" takes the lost-everything hop.
  const stuck = await browser(localpart);
  const offered = await stuck.reached("interrupted");
  expect(offered.restart).toBeUndefined();
  expect(offered.startOver).toBeDefined();
  offered.startOver?.();
  expect(stuck.lostHops()).toBe(1);
  stuck.chat.stop();

  // Back from the hop: the click archives the half-made vault, replaces the identity and shows a fresh key.
  const again = await browser(localpart, null, await forceResetEnvelope(localpart));
  const confirm = await again.reached("lost_confirm");
  confirm.reset();
  const fresh = await again.reached("save_key", 60_000);
  expect(fresh.key).not.toBe(shown.key);
  fresh.save();
  await again.reached("ready", 60_000);
  const restarted = await again.masterKey();
  expect(restarted).not.toBe(halfMade);
  expect(await again.crypto.isSecretStorageReady()).toBe(true);
  expect(await again.crypto.getActiveSessionBackupVersion()).not.toBeNull();

  // A new browser now unlocks with the fresh key, as for any finished setup.
  const later = await browser(localpart);
  const locked = await later.reached("locked");
  expect(await locked.unlock(fresh.key)).toBe("unlocked");
}, 240_000);

// Every call the page made here is one the edge lets through (deploy/services/synapse/client-allowlist.json).
afterAll(() => expect(refusedCalls()).toEqual([]));
