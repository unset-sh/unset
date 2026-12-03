// The recovery key through matrix-js-sdk 43.0.0 as it ships (old ADRs 0095 and 0100). The SDK makes the key, the
// signing keys, the vault and the backup; this file decides when to call it and holds the key in memory only while a
// call needs it, as Element does (element-web v1.12.35 InitialCryptoSetupStore.ts, ChangeRecoveryKeyBody.tsx,
// SecurityManager.ts). No offline (dehydrated) device: the server has MSC3814 off (private chat design, fix 2).
import { decodeBase64 } from "matrix-js-sdk/lib/base64.js";
import type { CryptoBackend } from "matrix-js-sdk/lib/common-crypto/CryptoBackend.js";
import { type CryptoApi, type CryptoCallbacks, decodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/index.js";
import type {
  GeneratedSecretStorageKey,
  KeyBackupInfo,
  KeyBackupRoomSessions,
} from "matrix-js-sdk/lib/crypto-api/index.js";
import { type MatrixClient, MatrixError, Method } from "matrix-js-sdk/lib/matrix.js";
import type { SecretStorageKeyDescriptionAesV1 } from "matrix-js-sdk/lib/secret-storage.js";
import decryptAESSecretStorageItem from "matrix-js-sdk/lib/utils/decryptAESSecretStorageItem.js";
import encryptAESSecretStorageItem from "matrix-js-sdk/lib/utils/encryptAESSecretStorageItem.js";
import type { UnlockOutcome } from "../core/chat.ts";

export type KeyFacts = {
  /** The account has a signing identity on the server. */
  readonly hasIdentity: boolean;
  /** This browser holds all three private signing keys. */
  readonly holdsKeys: boolean;
  /** The vault holds the signing keys and the backup key under its default key, and a backup exists. */
  readonly vaultComplete: boolean;
  readonly crossSigningReady: boolean;
  /** This device is signed by the account's own cross-signing key. */
  readonly deviceCrossSigned: boolean;
  /**
   * The server holds no default secret storage key and no key backup, not even part of a vault: nothing was ever
   * locked under a key, so "Start setup again" may replace the identity. With either, only the passkey or the recovery
   * key goes on. The door and Synapse check the same two (apps/chat-door resetAuth, `org.unset.reset`).
   */
  readonly restartable: boolean;
  /** The vault's default key id as the server has it ("" when malformed), or null with none; and the backup's version. */
  readonly defaultKey: string | null;
  readonly backupVersion: string | null;
};

/** Whether the server's vault key and backup are still the ones `before` saw (a setup's writes depend on them). */
export const sameVault = (before: KeyFacts, now: KeyFacts): boolean =>
  before.hasIdentity === now.hasIdentity &&
  before.defaultKey === now.defaultKey &&
  before.backupVersion === now.backupVersion;

/**
 * - setup: no identity yet, or this browser holds the keys but left before the vault and backup were complete;
 * - interrupted: an identity, no complete vault, and this browser holds none of its keys: a setup stopped between the
 *   identity upload and the vault, in a browser that is gone or lost its data. Nothing here can finish it. When it is
 *   `restartable`, a fresh unset.sh step-up may replace the identity (resetIdentity) and setup starts again with a
 *   fresh key: the unconfirmed one was never written;
 * - ready: cross-signing ready here and this device cross-signed;
 * - locked: anything else. With OnlySignedDevicesIsolationMode nobody shares message keys with this device until the
 *   recovery key signs it, so a locked browser shows no messages.
 */
export function phaseOf(facts: KeyFacts): "setup" | "interrupted" | "locked" | "ready" {
  if (!facts.hasIdentity || (facts.holdsKeys && !facts.vaultComplete)) return "setup";
  if (!facts.vaultComplete) return "interrupted";
  return facts.crossSigningReady && facts.deviceCrossSigned ? "ready" : "locked";
}

export async function readFacts(client: MatrixClient, crypto: CryptoApi, userId: string): Promise<KeyFacts> {
  const [hasIdentity, status, vault, backup, ready, device] = await Promise.all([
    crypto.userHasCrossSigningKeys(userId, true),
    crypto.getCrossSigningStatus(),
    vaultOnServer(client, userId),
    crypto.getKeyBackupInfo(),
    crypto.isCrossSigningReady(),
    crypto.getDeviceVerificationStatus(userId, client.getDeviceId() ?? ""),
  ]);
  const local = status.privateKeysCachedLocally;
  return {
    hasIdentity,
    holdsKeys: local.masterKey && local.selfSigningKey && local.userSigningKey,
    vaultComplete: vault.complete && backup !== null,
    crossSigningReady: ready,
    deviceCrossSigned: device?.crossSigningVerified === true,
    restartable: vault.defaultKey === null && backup === null,
    defaultKey: vault.defaultKey,
    backupVersion: backup?.version ?? null,
  };
}

const VAULT_SECRETS = [
  "m.cross_signing.master",
  "m.cross_signing.self_signing",
  "m.cross_signing.user_signing",
  "m.megolm_backup.v1",
] as const;

/**
 * Whether the vault is complete, read from the server itself: the SDK's own reads answer from the first sync, which
 * Synapse may serve from a 2-minute cache taken before the vault was written (old ADR 0100, live run 2026-11-21), and
 * a reload in that window would ask to make a new key over the saved one.
 */
async function vaultOnServer(
  client: MatrixClient,
  userId: string,
): Promise<{ readonly defaultKey: string | null; readonly complete: boolean }> {
  const [stored, ...secrets] = await Promise.all(
    ["m.secret_storage.default_key", ...VAULT_SECRETS].map((type) => accountData(client, userId, type)),
  );
  if (stored == null) return { defaultKey: null, complete: false };
  const keyId = typeof stored.key === "string" ? stored.key : "";
  const complete =
    keyId !== "" &&
    secrets.every((secret) => {
      const encrypted = secret?.encrypted;
      return typeof encrypted === "object" && encrypted !== null && keyId in encrypted;
    });
  return { defaultKey: keyId, complete };
}

const accountDataPath = (userId: string, type: string) =>
  `/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(type)}`;

async function accountData(client: MatrixClient, userId: string, type: string) {
  try {
    return await client.http.authedRequest<Record<string, unknown>>(Method.Get, accountDataPath(userId, type));
  } catch (e) {
    if (e instanceof MatrixError && e.errcode === "M_NOT_FOUND") return null;
    throw e;
  }
}

/**
 * Every vault a new key replaced, with the backup version its key opens, so an old recovery key found later still
 * reads the history it locked (unlockArchived). Only the door appends to it (the module's archive-vault) and only
 * apps/api deleteHistory empties it; the page reads it. One list: the client API cannot list account data types.
 */
export const ARCHIVE_TYPE = "sh.unset.chat.archived_vaults";
type ArchivedVault = {
  readonly key_id: string;
  readonly key: Record<string, unknown>;
  readonly secrets: Record<string, unknown>;
  readonly backup_version: string | null;
};

const archivedVaults = async (client: MatrixClient, userId: string): Promise<ArchivedVault[]> => {
  const vaults = (await accountData(client, userId, ARCHIVE_TYPE))?.vaults;
  return Array.isArray(vaults) ? (vaults as ArchivedVault[]) : [];
};

/**
 * The recovery key while a setup or an unlock runs, and the SDK's two callbacks over it. Outside `during` nothing is
 * held and the SDK is answered null, so it never gets a key it was not given for this work.
 */
export function createKeyHolder() {
  let held: { keyId: string | null; key: Uint8Array<ArrayBuffer> } | null = null;
  const callbacks: CryptoCallbacks = {
    getSecretStorageKey: ({ keys }) =>
      Promise.resolve(
        held?.keyId != null && held.keyId in keys
          ? ([held.keyId, held.key] as [string, Uint8Array<ArrayBuffer>])
          : null,
      ),
    // A new vault's key id is known only once the SDK has added it.
    cacheSecretStorageKey: (keyId, _info, key) => {
      if (held !== null && held.keyId === null && held.key === key) held.keyId = keyId;
    },
  };
  async function during<T>(keyId: string | null, key: Uint8Array<ArrayBuffer>, work: () => Promise<T>): Promise<T> {
    held = { keyId, key };
    try {
      return await work();
    } finally {
      held = null;
    }
  }
  return { callbacks, during };
}

export type Keys = {
  readonly client: MatrixClient;
  readonly crypto: CryptoApi;
  readonly holder: ReturnType<typeof createKeyHolder>;
};

/**
 * Setup up to the key the person saves: only the key, made in this page. Nothing reaches the server until the person
 * says it is saved (storeKey), so a setup left here leaves no identity behind and starts again with a fresh key.
 */
export const makeKey = ({ crypto }: Keys): Promise<GeneratedSecretStorageKey> =>
  crypto.createRecoveryKeyFromPassphrase();

/**
 * Setup once the key is saved. For an account with no identity, its signing keys first (`setupNewCrossSigning`
 * replaces a pair made here but never uploaded; the first upload needs no approval, MSC3967, so a 401 because another
 * identity exists fails the step), since the vault stores them. Then a new vault under the key and a new backup; true
 * only when both are confirmed. Old backup versions always stay (keepingBackups): only apps/api deletes them, on the
 * member's passkey, and the edge refuses a DELETE under /room_keys/ (deploy/services/synapse/README.md).
 */
export async function storeKey(
  { client, crypto, holder }: Keys,
  key: GeneratedSecretStorageKey,
  hasIdentity: boolean,
): Promise<boolean> {
  if (!hasIdentity) {
    await crypto.bootstrapCrossSigning({
      setupNewCrossSigning: true,
      authUploadDeviceSigningKeys: (makeRequest) => makeRequest(null).then(() => undefined),
    });
  }
  const store = () =>
    holder.during(null, key.privateKey, () =>
      crypto.bootstrapSecretStorage({
        createSecretStorageKey: () => Promise.resolve(key),
        setupNewSecretStorage: true,
        setupNewKeyBackup: true,
      }),
    );
  await keepingBackups(client, store);
  return (await crypto.isSecretStorageReady()) && (await crypto.getActiveSessionBackupVersion()) !== null;
}

/**
 * Runs `work` while the SDK cannot see the server's current backup. A new backup first deletes every version
 * `GET /room_keys/version` names (matrix-js-sdk 43.0.0 rust-crypto/backup.ts setupKeyBackup, deleteAllKeyBackupVersions);
 * answered "none" during the setup, the SDK attempts no DELETE and the old versions stay for an old recovery key
 * (unlockArchived). No other request of the setup reads that route.
 * shortcut: wraps the client's own request function, tied to the pinned SDK; upgrade when the SDK can make a backup
 * without deleting the old one, and recheck this whenever matrix-js-sdk moves.
 */
async function keepingBackups<T>(client: MatrixClient, work: () => Promise<T>): Promise<T> {
  const http = client.http;
  // Put back afterwards as it was: the prototype's method, or verification.ts encryptVerification's wrapper over it.
  const previous = http.authedRequest.bind(http);
  const request = previous as (...args: unknown[]) => Promise<unknown>;
  http.authedRequest = ((method: Method, path: string, ...rest: unknown[]) =>
    method === Method.Get && path === "/room_keys/version"
      ? Promise.reject(new MatrixError({ errcode: "M_NOT_FOUND", error: "kept" }, 404))
      : request(method, path, ...rest)) as typeof http.authedRequest;
  try {
    return await work();
  } finally {
    http.authedRequest = previous;
  }
}

/**
 * Runs `work` while the SDK sees no vault, so a new identity's private keys are not written into a vault whose key is
 * lost (matrix-js-sdk 43.0.0 rust-crypto/CrossSigningIdentity.ts resetCrossSigning exports before it uploads).
 * shortcut: replaces the client's own method, tied to the pinned SDK; recheck whenever matrix-js-sdk moves.
 */
async function withoutVault<T>(client: MatrixClient, work: () => Promise<T>): Promise<T> {
  const storage = client.secretStorage;
  storage.hasKey = () => Promise.resolve(false);
  try {
    return await work();
  } finally {
    delete (storage as { hasKey?: unknown }).hasKey;
  }
}

/**
 * "Start setup again": a new identity in place of the half-made one, through user-interactive auth with the door's
 * envelope around a `reset` ticket (`org.unset.reset`, deploy/services/synapse/README.md, the UIA rule). Synapse
 * reads the operation and the vault from the UIA session, so the first request, without auth, opens one. Partners who
 * saw the old identity are warned of the change as for any reset. Its keys stay in this browser, so setup goes on
 * from `setup`.
 */
export const resetIdentity = (keys: Keys, userId: string, envelope: string): Promise<void> =>
  replaceIdentity(keys, userId, (session, user) => ({
    type: "org.unset.reset",
    identifier: { type: "m.id.user", user },
    envelope,
    session,
  }));

/** A new identity, the UIA stage built for the session Synapse opens on the first, unauthenticated try. */
async function replaceIdentity(
  { crypto }: Keys,
  userId: string,
  auth: (session: string, user: string) => Record<string, unknown>,
): Promise<void> {
  const user = userId.slice(1, userId.indexOf(":"));
  await crypto.bootstrapCrossSigning({
    setupNewCrossSigning: true,
    authUploadDeviceSigningKeys: async (makeRequest) => {
      let session: unknown;
      try {
        await makeRequest(null);
        return;
      } catch (e) {
        session = e instanceof MatrixError && e.httpStatus === 401 ? e.data.session : undefined;
        if (typeof session !== "string") throw e;
      }
      await makeRequest(auth(session, user));
    },
  });
}

/**
 * "Lost your passkey and recovery key?": a new identity through user-interactive auth with the door's envelope around
 * the API's erase-key ticket (`org.unset.force_reset`), then the old vault into the archive (`archive`, the door) and
 * its default key cleared, so setup runs as for a new account. The identity goes first, so a refused ticket (one that
 * ran out while the member read the screen) leaves the vault as it was. The old backup stays (storeKey keeps it).
 */
export async function resetLost(
  keys: Keys,
  userId: string,
  envelope: string,
  archive: () => Promise<boolean>,
): Promise<void> {
  const { client } = keys;
  await withoutVault(client, () =>
    replaceIdentity(keys, userId, (session, user) => ({
      type: "org.unset.force_reset",
      identifier: { type: "m.id.user", user },
      envelope,
      session,
    })),
  );
  if (!(await archive())) throw new Error("archive refused");
  // The SDK reads the vault from its synced copy, so this waits for the change to come back over sync.
  await client.setAccountData("m.secret_storage.default_key", {});
}

/**
 * "Unlock older messages with an old recovery key": the archived vault this key opens, if any; its backup key read
 * from it (the SDK's own AES secret format), and every room key of that old backup version imported here, as Element's
 * restore does (matrix-js-sdk 43.0.0 rust-crypto/backup.ts importKeyBackup), but with `importRoomKeys` rather than
 * `importBackedUpRoomKeys`: they are not marked as in a backup, so the SDK uploads them to the current one
 * (rust-crypto.ts onRoomKeysUpdated, maybeUploadKey) and a later browser reads them with today's key alone.
 */
export async function unlockArchived(
  { client, crypto }: Keys,
  userId: string,
  typed: string,
): Promise<"unlocked" | "wrong_key" | "failed"> {
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = decodeRecoveryKey(typed.replace(/\s+/g, ""));
  } catch {
    return "wrong_key";
  }
  try {
    for (const vault of await archivedVaults(client, userId)) {
      if (typeof vault.backup_version !== "string" || typeof vault.key_id !== "string") continue;
      if (!(await client.secretStorage.checkKey(key, vault.key as unknown as SecretStorageKeyDescriptionAesV1)))
        continue;
      const secret = vault.secrets["m.megolm_backup.v1"] as { encrypted?: Record<string, unknown> } | null;
      const encrypted = secret?.encrypted?.[vault.key_id];
      if (encrypted === undefined) return "failed";
      const backupKey = decodeBase64(await decryptAESSecretStorageItem(encrypted as never, key, "m.megolm_backup.v1"));
      const version = encodeURIComponent(vault.backup_version);
      const info = await client.http.authedRequest<KeyBackupInfo>(Method.Get, `/room_keys/version/${version}`);
      const decryptor = await (crypto as CryptoBackend).getBackupDecryptor(info, backupKey);
      try {
        const backup = await client.http.authedRequest<{ rooms: Record<string, { sessions: KeyBackupRoomSessions }> }>(
          Method.Get,
          "/room_keys/keys",
          { version: vault.backup_version },
        );
        const sessions = [];
        for (const [roomId, room] of Object.entries(backup.rooms))
          for (const session of await decryptor.decryptSessions(room.sessions))
            sessions.push({ ...session, room_id: roomId });
        await crypto.importRoomKeys(sessions);
      } finally {
        decryptor.free();
      }
      return "unlocked";
    }
  } catch {
    return "failed";
  }
  return "wrong_key";
}

/**
 * Before a new key replaces the vault of an unlocked browser: every room key in the current backup into this
 * browser's store. The new backup is filled from this store, so the new key alone reads the whole history; the old
 * version stays too, archived for the old key. True once the restore ran.
 */
export async function keepHistory({ crypto }: Keys): Promise<boolean> {
  try {
    await crypto.restoreKeyBackup();
    return true;
  } catch {
    return false;
  }
}

/**
 * A new browser with the saved key. The key is checked against the vault's default key first (as Element's
 * AccessSecretStorageDialog does), so a wrong one writes nothing. Then the signing keys from the vault, which sign this
 * device, the backup key, and the backup turned on here.
 */
export async function unlock(keys: Keys, userId: string, typed: string): Promise<UnlockOutcome> {
  const { client, crypto, holder } = keys;
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = decodeRecoveryKey(typed.replace(/\s+/g, ""));
  } catch {
    return "wrong_key";
  }
  let keyId: string;
  try {
    const found = await client.secretStorage.getKey();
    if (found === null) return "unfinished";
    keyId = found[0];
    if (!(await client.secretStorage.checkKey(key, found[1]))) return "wrong_key";
    if (!(await readFacts(client, crypto, userId)).vaultComplete) return "unfinished";
  } catch {
    return "failed";
  }
  try {
    await holder.during(keyId, key, async () => {
      await crypto.getUserDeviceInfo([userId], true);
      await crypto.bootstrapCrossSigning({});
      await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
      await crypto.checkKeyBackupAndEnable();
    });
  } catch {
    return "failed";
  }
  return "unlocked";
}

/** The copy's name: the HKDF info its room keys are encrypted under, as a vault secret's name is. */
const SPACE_COPY = "sh.unset.chat.keyBackup";
/** A stock PDS's blob upload limit (@atproto/pds 0.6.0 config `blobUploadLimit`); the lexicon's maxSize. */
export const SPACE_COPY_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The member's copy of their room keys for their own space (lexicons/sh/unset/chat/keyBackup.json), all in the SDK's
 * own secret storage format (m.secret_storage.v1.aes-hmac-sha2): the room keys (`exportRoomKeysAsJson`) under the
 * backup key this browser holds since its unlock, then beside them the vault's own copy of that backup key, which only
 * the recovery key opens, and that key's description to check a typed key against. So the file alone, with the
 * recovery key, reads the history even when the chat server lost the vault and the backup. `keyCount` is how many room
 * keys it holds. Null when this browser holds no backup key, or one the current backup does not take (another browser
 * made a new key), or the file would pass the limit.
 * shortcut: a history past 5 MiB of keys is not copied; split it over records once a member's copy reports more than
 * 15,000 keys (`keyCount`, about two thirds of that size).
 */
export async function spaceCopy(
  { client, crypto }: Keys,
  userId: string,
): Promise<{ readonly file: Uint8Array; readonly keyCount: number } | null> {
  const [backupKey, info, stored] = await Promise.all([
    crypto.getSessionBackupPrivateKey(),
    crypto.getKeyBackupInfo(),
    accountData(client, userId, "m.secret_storage.default_key"),
  ]);
  const keyId = typeof stored?.key === "string" ? stored.key : null;
  if (backupKey === null || info === null || keyId === null) return null;
  // getBackupDecryptor refuses a key that is not the backup's (rust-crypto.ts, "does not match").
  const decryptor = await (crypto as CryptoBackend).getBackupDecryptor(info, backupKey).catch(() => null);
  if (decryptor === null) return null;
  decryptor.free();
  const [key, vaulted] = await Promise.all([
    accountData(client, userId, `m.secret_storage.key.${keyId}`),
    accountData(client, userId, "m.megolm_backup.v1"),
  ]);
  const wrapped = (vaulted?.encrypted as Record<string, unknown> | undefined)?.[keyId];
  if (key == null || wrapped === undefined) return null;
  const exported = await crypto.exportRoomKeysAsJson();
  const keyCount = (JSON.parse(exported) as unknown[]).length;
  const roomKeys = await encryptAESSecretStorageItem(exported, new Uint8Array(backupKey), SPACE_COPY);
  const file = new TextEncoder().encode(JSON.stringify({ v: 1, keyId, key, backupKey: wrapped, roomKeys }));
  return file.byteLength <= SPACE_COPY_MAX_BYTES ? { file, keyCount } : null;
}

/**
 * "Restore from my space": the copy opened with the typed recovery key (checked against the key it names, so a wrong
 * one reads nothing), and its room keys imported as unlockArchived does, so the SDK also backs them up again.
 */
export async function restoreSpaceCopy(
  { client, crypto }: Keys,
  file: Uint8Array,
  typed: string,
): Promise<"unlocked" | "wrong_key" | "failed"> {
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = decodeRecoveryKey(typed.replace(/\s+/g, ""));
  } catch {
    return "wrong_key";
  }
  try {
    const copy = JSON.parse(new TextDecoder().decode(file)) as {
      v?: unknown;
      key: never;
      backupKey: never;
      roomKeys: never;
    };
    if (copy.v !== 1) return "failed";
    if (!(await client.secretStorage.checkKey(key, copy.key))) return "wrong_key";
    const backupKey = decodeBase64(await decryptAESSecretStorageItem(copy.backupKey, key, "m.megolm_backup.v1"));
    await crypto.importRoomKeysAsJson(await decryptAESSecretStorageItem(copy.roomKeys, backupKey, SPACE_COPY));
    return "unlocked";
  } catch {
    return "failed";
  }
}
