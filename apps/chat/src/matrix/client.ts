// The chat client on the session the door handed over, as matrix-js-sdk 43.0.0 ships it, in Element's order
// (element-web v1.12.35 MatrixClientPeg.ts):
//   createClient({ baseUrl, accessToken, userId, deviceId, cryptoCallbacks })
//   initRustCrypto({ storageKey, cryptoDatabasePrefix: "unset-chat:<chat id>" })
//   setDeviceIsolationMode(new OnlySignedDevicesIsolationMode())
//   startClient({ lazyLoadMembers: true }), with the default in-memory sync store
// OnlySignedDevicesIsolationMode (private chat design, fix 1; replaces old ADR 0104's AllDevicesIsolationMode): room
// keys go only to devices their owner cross-signed, and only messages from such devices decrypt. A browser that has not
// entered the recovery key is not cross-signed, so it gets no keys and the page shows it locked, with no messages; so
// does any device our servers mint. The import is lib/matrix.js, not the browser entry, which would also open a legacy
// crypto store for every account (old ADR 0099).
import { CryptoEvent, OnlySignedDevicesIsolationMode } from "matrix-js-sdk/lib/crypto-api/index.js";
import type { CryptoApi, CryptoCallbacks } from "matrix-js-sdk/lib/crypto-api/index.js";
import type { CryptoBackend } from "matrix-js-sdk/lib/common-crypto/CryptoBackend.js";
import {
  ClientEvent,
  createClient,
  HttpApiEvent,
  type MatrixClient,
  RoomEvent,
  SyncState,
} from "matrix-js-sdk/lib/matrix.js";
import { RustBackupManager } from "matrix-js-sdk/lib/rust-crypto/backup.js";
import { VerificationMethod } from "matrix-js-sdk/lib/types.js";
import type { ChatSession, ChatState, ErrorCode, UnlockOutcome } from "../core/chat.ts";
import type { Partner, SafetyDoor } from "../core/conversations.ts";
import type { ClaimOutcome, PushTarget, SpaceCopyStatus } from "../core/door.ts";
import { createConversations } from "./conversations.ts";
import {
  createKeyHolder,
  keepHistory,
  type Keys,
  makeKey,
  type KeyFacts,
  phaseOf,
  readFacts,
  resetIdentity,
  resetLost,
  restoreSpaceCopy,
  sameVault,
  spaceCopy,
  storeKey,
  unlock,
  unlockArchived,
} from "./recovery.ts";
import { encryptVerification } from "./verification.ts";

// Every room key goes to the backup as soon as it is made or received, not after the SDK's random wait of up to 10 s
// (spread for big rooms' many devices): a browser closed within it never backed up what it sent or read there.
Object.assign(RustBackupManager, { maxBackupLoopStartDelayMillis: 0 });

/** The account's own key store: another account in this browser opens other databases (old ADR 0095 decision 4). */
export const storePrefix = (userId: string): string => `unset-chat:${userId}`;

/** How long the first sync may take before the page says so. */
const FIRST_SYNC_MS = 30_000;
/** How long Log out waits for the key backup to catch up (old ADR 0095 decision 5). */
const BACKUP_WAIT_MS = 15_000;
/** How often a message that did not decrypt is tried again, for a key another browser backs up later. */
// shortcut: a key never backed up costs one backup request per 30 s while the page is open; back off (doubling to ten
// minutes) once Synapse's request log shows one device retrying `room_keys` for more than an hour.
const RETRY_MS = 30_000;
/** Every request the SDK makes without its own timeout. */
const REQUEST_DEADLINE_MS = 30_000;
/** How often a setup renews its claim, which the door holds two minutes (apps/chat-door domain/setup.ts). */
const CLAIM_RENEW_MS = 30_000;
/** The least time between two copies of the keys into the member's space, apart from those a new key makes. */
const SPACE_COPY_MS = 3_600_000;

export type ChatOptions = {
  /** The page's own origin: the edge sends /_matrix/client/* to the homeserver. */
  readonly baseUrl: string;
  /** Aborted when another tab takes chat over: the client stops, and the store is left alone. */
  readonly takenOver: AbortSignal;
  readonly onState: (state: ChatState) => void;
  /** The server stopped taking the token. */
  readonly onSignedOut: () => void;
  readonly door: {
    /** `takeOver`: from another browser that holds it. */
    readonly claim: (takeOver: boolean) => Promise<ClaimOutcome>;
    /** Ends the claim; `saved` once the vault is written, and the door then reports the key saved. */
    readonly release: (saved: boolean) => Promise<void>;
    /** Reports a setup this browser cannot finish (phase `interrupted`). */
    readonly interrupted: () => Promise<void>;
    /** The current vault into the archive, before a new key replaces it; true once kept (or none to keep). */
    readonly archive: () => Promise<boolean>;
    /** "Start setup again": the sign-in hop for a session and a second step-up ticket (`resetEnvelope`). */
    readonly restart: () => void;
    /** "Lost your passkey and recovery key?": the sign-in hop for a session and the erase key's ticket. */
    readonly lost: () => void;
    /** The sign-in hop again, for a new device once `logOut` ended this one. */
    readonly renew: () => void;
    readonly pushKey: () => Promise<PushTarget | null>;
    readonly logOut: () => Promise<boolean>;
    readonly names: (chatId: string) => Promise<Partner | null>;
    /** The encrypted key copy in the member's own space; `status` is null where their PDS keeps none. */
    readonly spaceCopy?: {
      readonly status: () => Promise<SpaceCopyStatus | null>;
      readonly save: (file: Uint8Array, keyCount: number) => Promise<boolean>;
      readonly read: () => Promise<Uint8Array | null>;
    };
  } & SafetyDoor;
  /** A Message link's chat id, "not_found", "rate_limited", or null; handed to the ready state. */
  readonly openWith: string | null;
  /** The door's envelope around the reset hop's second ticket: the one cross-signing reset it allows, used once. */
  readonly resetEnvelope?: string | null;
  /** The door's envelope around the lost-everything hop's erase-key ticket (`org.unset.force_reset`), used once. */
  readonly forceResetEnvelope?: string | null;
  /** Whether the member sees the page now, for read receipts. */
  readonly seen: () => boolean;
  /** The chat box: it never makes a key (setup runs only in a unset.cc tab), so it shows `setup_prompt` instead. */
  readonly box?: boolean;
  /**
   * The recovery key is in hand: `made` just now by setup (its vault is stored), or typed into an unlock that worked.
   * The page may forget stale chat passkeys and offer a new one before the chat shows; trust events wait meanwhile.
   */
  readonly afterKey?: (key: string, made: boolean) => Promise<void>;
};

export type Chat = {
  readonly stop: () => void;
  /** The backup catches up, the door ends the device, then this account's stores go; false when the door could not. */
  readonly logOut: () => Promise<boolean>;
};

export const chatClient = (session: ChatSession, baseUrl: string, cryptoCallbacks: CryptoCallbacks): MatrixClient =>
  createClient({
    baseUrl,
    accessToken: session.accessToken,
    userId: session.userId,
    deviceId: session.deviceId,
    cryptoCallbacks,
    localTimeoutMs: REQUEST_DEADLINE_MS,
    // No calls: without this a browser with WebRTC polls /voip/turnServer every minute, which the edge refuses.
    disableVoip: true,
    // SAS only: emoji and decimal (matrix/verification.ts says why not QR).
    verificationMethods: [VerificationMethod.Sas],
  });

/** Starts the client for this session. Every outcome reaches `onState` until it is stopped; nothing is thrown. */
export async function openChat(
  session: ChatSession,
  options: ChatOptions,
  makeClient: typeof chatClient = chatClient,
): Promise<Chat> {
  const holder = createKeyHolder();
  const client = makeClient(session, options.baseUrl, holder.callbacks);
  encryptVerification(client);
  const prefix = storePrefix(session.userId);
  let stopped = false;
  // While a setup or an unlock runs its own steps, the trust events it causes do not repaint the page.
  let busy = false;
  const backupPending = followBackup(client);
  let retrying: ReturnType<typeof setInterval> | undefined;
  let renewing: ReturnType<typeof setInterval> | undefined;
  let copying: ReturnType<typeof setInterval> | undefined;
  const chat: Chat = {
    stop: () => {
      stopped = true;
      clearInterval(retrying);
      clearInterval(renewing);
      clearInterval(copying);
      client.stopClient();
    },
    logOut: async () => {
      busy = true;
      await backupPending.settled(BACKUP_WAIT_MS);
      chat.stop();
      if (!(await options.door.logOut())) return false;
      await client.clearStores({ cryptoDatabasePrefix: prefix });
      return true;
    },
  };
  const tell = (state: ChatState) => stopped || options.onState(state);
  const fail = (code: ErrorCode) => {
    tell({ kind: "error", code });
    chat.stop();
    return chat;
  };
  options.takenOver.addEventListener("abort", () => chat.stop(), { once: true });
  client.on(HttpApiEvent.SessionLoggedOut, () => {
    chat.stop();
    options.onSignedOut();
  });

  if (options.takenOver.aborted) return chat;
  // A device new to this browser cannot open a store an ended device left (its lock key is gone): wipe it first.
  if (session.newDevice) await client.clearStores({ cryptoDatabasePrefix: prefix });
  if (options.takenOver.aborted) return chat;
  try {
    await client.initRustCrypto({ storageKey: session.storageKey, cryptoDatabasePrefix: prefix });
  } catch {
    return fail("keys_unavailable");
  }
  const crypto = client.getCrypto();
  if (crypto === undefined) return fail("keys_unavailable");
  // The door kept this browser's device, but its store is gone: the server refuses the new store's keys for that id.
  if (!session.newDevice && (await storeLost(client, crypto, session))) {
    if (!(await options.door.logOut())) return fail("unavailable");
    chat.stop();
    options.door.renew();
    return chat;
  }
  crypto.setDeviceIsolationMode(new OnlySignedDevicesIsolationMode());
  await client.startClient({ lazyLoadMembers: true });
  if (!(await firstSync(client))) return fail("sync_timeout");

  const keys: Keys = { client, crypto, holder };
  let resetEnvelope = options.resetEnvelope ?? null;
  let forceResetEnvelope = options.forceResetEnvelope ?? null;
  let takeOver = false;
  // Every write a setup makes (the identity, the vault) follows a claim taken just before it, so a browser another one
  // took the setup from is refused before it writes. While claimed, the claim is renewed until it is released.
  const claim = async () => {
    const claimed = await options.door.claim(takeOver);
    takeOver = false;
    clearInterval(renewing);
    if (claimed === "claimed") {
      renewing = setInterval(() => {
        void options.door.claim(false).then((renewed) => {
          if (renewed !== "elsewhere") return;
          clearInterval(renewing);
          tell(elsewhere);
        });
      }, CLAIM_RENEW_MS);
    }
    return claimed;
  };
  const release = async (saved: boolean) => {
    clearInterval(renewing);
    await options.door.release(saved);
  };
  const elsewhere: ChatState = {
    kind: "setup_elsewhere",
    takeOver: () => {
      takeOver = true;
      busy = false;
      void report();
    },
  };
  /** A failure while this browser holds the setup claim: the claim is given back, so another browser need not wait. */
  const failHeld = async (code: ErrorCode) => {
    await release(false).catch(() => undefined);
    return fail(code);
  };
  const unclaimed = (claimed: ClaimOutcome) => (claimed === "elsewhere" ? tell(elsewhere) : fail("unavailable"));
  const conversations = createConversations(client, crypto, session.userId, options.seen, options.door);
  // The last copy in the member's space as the door last said, null where their PDS keeps none. Copies run one at a
  // time, so one asked for while another runs sees the time that one saved.
  let spaceSaved: number | null = null;
  /** The door said this session may not write a copy: the grant lacks its scope, or history was deleted since. */
  let copyBlocked = false;
  let copies = Promise.resolve();
  /** An unlock's restore from the server's backup: a copy waits for it, so it holds every key the backup gave. */
  let restored: Promise<unknown> = Promise.resolve();
  const copyToSpace = (force: boolean) => {
    const door = options.door.spaceCopy;
    if (door === undefined) return copies;
    copies = copies
      .then(() => restored)
      .then(async () => {
        const [offered, blocked] = [spaceSaved !== null, copyBlocked];
        const status = await door.status();
        spaceSaved = status?.savedAt ?? null;
        copyBlocked = status?.writable === false;
        const due = force || spaceSaved === null || Date.now() - spaceSaved >= SPACE_COPY_MS;
        if (status?.writable === true && due && !stopped) {
          const copy = await spaceCopy(keys, session.userId).catch(() => null);
          // A browser holding fewer keys never replaces a fuller copy, unless a new key made that one unreadable.
          const fuller = force || status.keyCount === null || (copy !== null && copy.keyCount >= status.keyCount);
          if (copy !== null && fuller && (await door.save(copy.file, copy.keyCount))) spaceSaved = Date.now();
        }
        if ((spaceSaved !== null) !== offered || copyBlocked !== blocked) await report();
      })
      .catch(() => undefined);
    return copies;
  };
  const fromSpace = async (typed: string) => {
    const file = await options.door.spaceCopy?.read();
    return file == null ? "failed" : restoreSpaceCopy(keys, file, typed);
  };
  let pusher: Promise<unknown> | undefined;
  // Each report makes earlier ones stale, so trust events arriving together start one setup, never a second key.
  let latest = 0;
  const report = async () => {
    const mine = ++latest;
    if (busy) return;
    const facts = await readFacts(client, crypto, session.userId).catch(() => null);
    if (mine !== latest || busy) return;
    // A read that fails never leads to setup, which could replace a vault that exists (fail closed).
    if (facts === null) return void fail("unavailable");
    const phase = phaseOf(facts);
    // Back from the lost-everything hop: the reset still waits for the member's click.
    if (forceResetEnvelope !== null && phase !== "setup")
      return tell({ kind: "lost_confirm", reset: () => void resetLostKeys(facts) });
    if (phase === "setup") return options.box ? tell({ kind: "setup_prompt" }) : setUp(facts, false);
    if (phase === "interrupted") {
      void options.door.interrupted().catch(() => undefined);
      if (options.box) return tell({ kind: "interrupted" });
      // Part of a vault or a backup exists, so only the lost-everything reset, which archives it, may replace it.
      if (!facts.restartable) return tell({ kind: "interrupted", startOver: options.door.lost });
      // Back from the hop with the envelope, the reset still waits for the member's click.
      if (resetEnvelope === null) return tell({ kind: "interrupted", restart: options.door.restart });
      return tell({ kind: "interrupted", restart: () => void restart(), confirmed: true });
    }
    if (phase === "locked")
      return tell({ kind: "locked", unlock: tryKey, ...(options.box ? {} : { lost: options.door.lost }) });
    pusher ??= options.door.pushKey().then((target) => target && registerPusher(client, target));
    retrying ??= setInterval(() => retryFailed(client, crypto), RETRY_MS);
    if (copying === undefined) {
      copying = setInterval(() => void copyToSpace(false), SPACE_COPY_MS);
      void copyToSpace(false);
    }
    tell({
      kind: "ready",
      conversations,
      names: options.door.names,
      openWith: options.openWith,
      newKey: () => void setUp(facts, true),
      oldKey: (typed) => unlockArchived(keys, session.userId, typed),
      ...(spaceSaved === null ? {} : { fromSpace }),
      ...(copyBlocked ? { copySignIn: true as const } : {}),
    });
  };
  const tryKey = async (typed: string): Promise<UnlockOutcome> => {
    busy = true;
    const outcome = await unlock(keys, session.userId, typed).finally(() => (busy = false));
    if (outcome !== "unlocked") return outcome;
    // History that arrived while locked: read it from the backup, as Element does after an unlock.
    restored = crypto.restoreKeyBackup().catch(() => undefined);
    await withKey(typed, false);
    await report();
    return outcome;
  };
  /** "Start setup again", back from its hop: the half-made identity goes, then setup runs as for a new account. */
  const restart = async () => {
    const envelope = resetEnvelope;
    if (envelope === null || busy) return;
    resetEnvelope = null;
    busy = true;
    tell({ kind: "setting_up" });
    const claimed = await claim();
    if (claimed !== "claimed") return unclaimed(claimed);
    // Read again just before the reset: a vault or a backup that appeared meanwhile is never replaced (fail closed).
    const facts = await readFacts(client, crypto, session.userId).catch(() => null);
    if (facts === null || phaseOf(facts) !== "interrupted" || !facts.restartable) return failHeld("setup_failed");
    if (
      !(await resetIdentity(keys, session.userId, envelope).then(
        () => true,
        () => false,
      ))
    )
      return failHeld("setup_failed");
    busy = false;
    await report();
  };
  /**
   * "Lost your passkey and recovery key?", back from its hop: the identity is replaced and the old vault archived
   * (resetLost), then setup runs as for a new account, keeping the old backup. Partners see the key change.
   */
  const resetLostKeys = async (before: KeyFacts) => {
    const envelope = forceResetEnvelope;
    if (envelope === null || busy) return;
    forceResetEnvelope = null;
    busy = true;
    tell({ kind: "setting_up" });
    const claimed = await claim();
    if (claimed !== "claimed") return unclaimed(claimed);
    const facts = await readFacts(client, crypto, session.userId).catch(() => null);
    if (facts === null || !sameVault(before, facts)) return failHeld("setup_failed");
    if (
      !(await resetLost(keys, session.userId, envelope, options.door.archive).then(
        () => true,
        () => false,
      ))
    )
      return failHeld("setup_failed");
    busy = false;
    await report();
  };
  /**
   * Old ADR 0100 decision 3, without its typed check: claim, make the key, show it; `save` stores it once the member
   * says it is saved. A restart before that makes and shows a fresh key: the unconfirmed one never reached the server.
   * `replacing`: "Get a new recovery key" in an unlocked browser, which the member may still cancel.
   */
  const setUp = async (before: KeyFacts, replacing: boolean) => {
    busy = true;
    tell({ kind: "setting_up" });
    const claimed = await claim();
    if (claimed !== "claimed") return unclaimed(claimed);
    const key = await makeKey(keys).catch(() => null);
    if (key?.encodedPrivateKey === undefined) return failHeld("setup_failed");
    const cancel = async () => {
      await release(false);
      busy = false;
      await report();
    };
    tell({
      kind: "save_key",
      key: key.encodedPrivateKey,
      save: () => void store(key, before, replacing),
      ...(replacing ? { cancel: () => void cancel() } : {}),
    });
  };
  const store = async (key: Parameters<typeof storeKey>[1], before: KeyFacts, replacing: boolean) => {
    tell({ kind: "setting_up" });
    // The claim may have run out, or gone to another browser, while the key was being saved: it is taken again before
    // the vault is written, and a browser that lost it writes nothing.
    const claimed = await claim();
    if (claimed !== "claimed") return unclaimed(claimed);
    // Another browser may have written meanwhile (taken over, then done): the server is read again, and any change
    // stops this setup before it writes, so its key never replaces theirs.
    const now = await readFacts(client, crypto, session.userId).catch(() => null);
    if (now === null || !sameVault(before, now)) {
      await release(false);
      return fail("setup_failed");
    }
    const hasIdentity = before.hasIdentity;
    // A new key replaces a working one: history the old backup alone holds comes here first, so the new backup has it,
    // and the old vault is archived for the old key. The old backup version stays on the server either way.
    if (replacing && !(await keepHistory(keys))) return failHeld("setup_failed");
    if (replacing && !(await options.door.archive().catch(() => false))) return failHeld("setup_failed");
    if (!(await storeKey(keys, key, hasIdentity).catch(() => false))) return failHeld("setup_failed");
    await release(true);
    // A new key makes a new backup key, which the last copy in the space does not open.
    void copyToSpace(true);
    if (key.encodedPrivateKey !== undefined) await withKey(key.encodedPrivateKey, true);
    busy = false;
    await report();
  };
  const withKey = async (key: string, made: boolean) => {
    busy = true;
    await options.afterKey?.(key, made).catch(() => undefined);
    busy = false;
  };
  // This device's own signature, made by an unlock, arrives with the next /keys/query for us (old ADR 0100 d5).
  client.on(CryptoEvent.UserTrustStatusChanged, (userId) => userId === session.userId && void report());
  client.on(CryptoEvent.KeysChanged, () => void report());
  client.on(CryptoEvent.DevicesUpdated, (users) => users.includes(session.userId) && void report());
  await report();
  return chat;
}

/** The server holds other identity keys for this device than its store here, before the first sync uploads any. */
async function storeLost(client: MatrixClient, crypto: CryptoApi, { userId, deviceId }: ChatSession): Promise<boolean> {
  const answer = await client.downloadKeysForUsers([userId]).catch(() => null);
  const onServer = answer?.device_keys[userId]?.[deviceId]?.keys[`ed25519:${deviceId}`];
  return onServer !== undefined && onServer !== (await crypto.getOwnDeviceKeys()).ed25519;
}

/**
 * This device's pusher, so the door counts unread conversations (old ADRs 0094 and 0101): `event_id_only`, so the
 * door is sent ids and counts, never a sender or a message.
 */
async function registerPusher(client: MatrixClient, target: PushTarget): Promise<void> {
  await client
    .setPusher({
      kind: "http",
      app_id: "sh.unset.count",
      app_display_name: "unset.sh",
      device_display_name: "unset.sh count",
      lang: "en",
      pushkey: target.pushkey,
      data: { url: target.url, format: "event_id_only" },
      append: false,
    })
    .catch(() => undefined);
}

/**
 * Whether the key backup may still have keys to upload, from the SDK's own events: KeyBackupStatus, and
 * KeyBackupSessionsRemaining, whose 0 means the upload loop has nothing left (src/rust-crypto/backup.ts). A loop that
 * keeps failing never says 0, so Log out's wait is bounded; a key made in its last seconds is then lost.
 */
function followBackup(client: MatrixClient) {
  let pending = false;
  const waiting = new Set<() => void>();
  const set = (next: boolean) => {
    pending = next;
    if (!pending) for (const wake of waiting) wake();
  };
  client.on(CryptoEvent.KeyBackupStatus, set);
  client.on(CryptoEvent.KeyBackupSessionsRemaining, (count) => set(count > 0));
  // A room key made here (a send) or received restarts the upload loop.
  client.on(RoomEvent.LocalEchoUpdated, () => set(true));
  client.on(ClientEvent.ReceivedToDeviceMessage, ({ message }) => message.type.includes("room_key") && set(true));
  return {
    settled: (ms: number) =>
      new Promise<void>((resolve) => {
        if (!pending) return resolve();
        const done = () => {
          clearTimeout(timer);
          waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        waiting.add(done);
      }),
  };
}

/**
 * Every loaded message that did not decrypt is tried again. The SDK asks the key backup for a missing key on each
 * failed try (PerSessionKeyBackupDownloader), but only then: nothing tells it when another browser uploads the key.
 */
function retryFailed(client: MatrixClient, crypto: CryptoApi): void {
  for (const room of client.getRooms())
    for (const event of room.getLiveTimeline().getEvents())
      if (event.isDecryptionFailure()) {
        // getCrypto() is the client's CryptoBackend; decryptEventIfNeeded skips an event that already failed.
        event.attemptDecryption(crypto as CryptoBackend, { isRetry: true }).catch(() => undefined);
      }
}

/** Resolves true on the first PREPARED or SYNCING, false at the deadline. */
function firstSync(client: MatrixClient): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(false), FIRST_SYNC_MS);
    const onSync = (state: SyncState) => (state === SyncState.Prepared || state === SyncState.Syncing) && done(true);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      client.off(ClientEvent.Sync, onSync);
      resolve(ok);
    };
    client.on(ClientEvent.Sync, onSync);
  });
}
