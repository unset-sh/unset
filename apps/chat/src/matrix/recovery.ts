// The recovery key through matrix-js-sdk 43.0.0 as it ships (old ADRs 0095 and 0100). The SDK makes the key, the
// signing keys, the vault and the backup; this file decides when to call it and holds the key in memory only while a
// call needs it, as Element does (element-web v1.12.35 InitialCryptoSetupStore.ts, ChangeRecoveryKeyBody.tsx,
// SecurityManager.ts). No offline (dehydrated) device: the server has MSC3814 off (private chat design, fix 2).
import { type CryptoApi, type CryptoCallbacks, decodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/index.js";
import type { GeneratedSecretStorageKey } from "matrix-js-sdk/lib/crypto-api/index.js";
import { type MatrixClient, MatrixError, Method } from "matrix-js-sdk/lib/matrix.js";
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

async function accountData(client: MatrixClient, userId: string, type: string) {
  const path = `/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(type)}`;
  try {
    return await client.http.authedRequest<Record<string, unknown>>(Method.Get, path);
  } catch (e) {
    if (e instanceof MatrixError && e.errcode === "M_NOT_FOUND") return null;
    throw e;
  }
}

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
 * only when both are confirmed.
 */
export async function storeKey(
  { crypto, holder }: Keys,
  key: GeneratedSecretStorageKey,
  hasIdentity: boolean,
): Promise<boolean> {
  if (!hasIdentity) {
    await crypto.bootstrapCrossSigning({
      setupNewCrossSigning: true,
      authUploadDeviceSigningKeys: (makeRequest) => makeRequest(null).then(() => undefined),
    });
  }
  await holder.during(null, key.privateKey, () =>
    crypto.bootstrapSecretStorage({
      createSecretStorageKey: () => Promise.resolve(key),
      setupNewSecretStorage: true,
      setupNewKeyBackup: true,
    }),
  );
  return (await crypto.isSecretStorageReady()) && (await crypto.getActiveSessionBackupVersion()) !== null;
}

/**
 * "Start setup again": a new identity in place of the half-made one, through user-interactive auth with the door's
 * envelope around a `reset` ticket (`org.unset.reset`, deploy/services/synapse/README.md, the UIA rule). Synapse
 * reads the operation and the vault from the UIA session, so the first request, without auth, opens one. Partners who
 * saw the old identity are warned of the change as for any reset. Its keys stay in this browser, so setup goes on
 * from `setup`.
 */
export async function resetIdentity({ crypto }: Keys, userId: string, envelope: string): Promise<void> {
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
      await makeRequest({ type: "org.unset.reset", identifier: { type: "m.id.user", user }, envelope, session });
    },
  });
}

/**
 * Before a new key replaces the vault of an unlocked browser: every room key in the current backup into this
 * browser's store. A new backup deletes every old version (matrix-js-sdk backup.ts setupKeyBackup), and the new one
 * is filled from this store, so a key held only by the old backup would be lost with it. True once the restore ran.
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
