// The recovery key through matrix-js-sdk: setup, unlock, reset and the key copies. The SDK makes the key, signing keys,
// vault and backup; this file decides when to call it and holds the key in memory only while a call needs it.
// There is no offline (dehydrated) device: the server has MSC3814 off. Design notes: docs/encryption.md.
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
import type { UnlockOutcome } from "../domain/chat.ts";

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
   * No default secret storage key and no key backup on the server: nothing was ever locked, so "Start setup again" may
   * replace the identity. apps/chat-door resetAuth checks the same two.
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
 * - interrupted: an identity, no complete vault, and none of its keys here (a setup stopped in a browser that is
 *   gone). When `restartable`, a fresh unset.sh step-up may replace the identity (resetIdentity);
 * - ready: cross-signing ready here and this device cross-signed;
 * - locked: anything else; a locked browser gets no message keys and shows no messages.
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
 * Whether the vault is complete, read from the server itself: the SDK's synced answer may come from Synapse's 2-minute
 * cache taken before the vault was written.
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
 * Every vault a new key replaced, with the backup version its key opens, so an old recovery key still reads the
 * history it locked (unlockArchived). One list, since the client API cannot list account data types.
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
 * held and the SDK is answered null.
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

/** Setup up to the key the person saves; nothing reaches the server until they say it is saved (storeKey). */
export const makeKey = ({ crypto }: Keys): Promise<GeneratedSecretStorageKey> =>
  crypto.createRecoveryKeyFromPassphrase();

/**
 * Setup once the key is saved: the signing keys first for an account with no identity (the vault stores them), then a
 * new vault and backup; true only when both are confirmed. Old backup versions stay (keepingBackups).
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
 * Runs `work` while the SDK sees no current backup, so a new backup does not DELETE the old versions (rust-crypto
 * backup.ts setupKeyBackup); they stay for an old recovery key (unlockArchived).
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
 * lost (rust-crypto resetCrossSigning exports before it uploads).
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
 * envelope around a `reset` ticket (`org.unset.reset`). Its keys stay in this browser, so setup goes on from `setup`.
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
 * "Lost your passkey and recovery key?": a new identity through user-interactive auth with the erase-key ticket
 * (`org.unset.force_reset`), then the old vault into the archive and its default key cleared. The identity goes
 * first, so a refused ticket leaves the vault as it was.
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
 * "Unlock older messages with an old recovery key": the archived vault this key opens, if any, and every room key of
 * its backup version, imported with `importRoomKeys` so the SDK uploads them to the current backup.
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
 * browser's store, so the new backup, filled from it, holds the whole history. True once the restore ran.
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
 * A new browser with the saved key, checked against the vault's default key first so a wrong one writes nothing; then
 * the signing keys, the backup key, and the backup turned on here.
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
 * The member's copy of their room keys for their own space (packages/lexicons/lexicons/sh/unset/chat/keyBackup.json), in the SDK's
 * secret storage format, readable with the recovery key alone. `keyCount` is how many keys it holds. Null when this
 * browser holds no backup key, the current backup does not take it, or the file would pass the limit.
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

/** "Restore from my space": the copy opened with the typed recovery key, its room keys imported as unlockArchived does. */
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
