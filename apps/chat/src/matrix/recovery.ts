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

const putAccountData = (client: MatrixClient, userId: string, type: string, content: object) =>
  client.http.authedRequest(Method.Put, accountDataPath(userId, type), undefined, content);

/**
 * Every vault a lost-everything reset replaced, with the backup version its key opens, so an old recovery key found
 * later still reads the history it locked (unlockArchived). apps/api deleteHistory deletes them, on the member's
 * passkey. One list rather than an event per vault: the client API cannot list account data types.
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
 * The current vault into the archive (its key description, its encrypted secrets and its backup's version, all as the
 * server holds them), before a new key overwrites its secrets: an old recovery key found later still opens its era
 * (unlockArchived). Both "Get a new recovery key" and the lost-everything reset call it.
 */
export async function archiveVault({ client }: Keys, userId: string, facts: KeyFacts): Promise<void> {
  if (facts.defaultKey === null || facts.defaultKey === "") return;
  const keyId = facts.defaultKey;
  const [key, ...secrets] = await Promise.all(
    [`m.secret_storage.key.${keyId}`, ...VAULT_SECRETS].map((type) => accountData(client, userId, type)),
  );
  const vaults = await archivedVaults(client, userId);
  if (key == null) throw new Error("vault key missing");
  // A reset that stopped after this write and runs again adds no second copy.
  if (vaults.some((vault) => vault.key_id === keyId)) return;
  const archived: ArchivedVault = {
    key_id: keyId,
    key,
    secrets: Object.fromEntries(VAULT_SECRETS.map((name, i) => [name, secrets[i] ?? null])),
    backup_version: facts.backupVersion,
  };
  await putAccountData(client, userId, ARCHIVE_TYPE, { vaults: [...vaults, archived] });
}

/**
 * "Lost your passkey and recovery key?": the current vault goes to the archive, its default key is cleared so setup
 * runs as for a new account, then a new identity through user-interactive auth with the API's erase-key ticket
 * (`org.unset.force_reset`). The old backup stays on the server (storeKey keeps it), so nothing that key locked is lost.
 */
export async function resetLost(keys: Keys, userId: string, facts: KeyFacts, ticket: string): Promise<void> {
  const { client } = keys;
  await archiveVault(keys, userId, facts);
  // Cleared first: with a default key the SDK writes the new signing keys into the old vault, whose key is lost. The
  // SDK reads the vault from its synced copy, so this waits for the change to come back over sync (setAccountData).
  await client.setAccountData("m.secret_storage.default_key", {});
  await replaceIdentity(keys, userId, (session, user) => ({
    type: "org.unset.force_reset",
    identifier: { type: "m.id.user", user },
    ticket,
    session,
  }));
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
