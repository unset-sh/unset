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
};

/**
 * - setup: no identity yet, or this browser holds the keys but left before the vault and backup were complete;
 * - ready: cross-signing ready here and this device cross-signed;
 * - locked: anything else. With OnlySignedDevicesIsolationMode nobody shares message keys with this device until the
 *   recovery key signs it, so a locked browser shows no messages.
 */
export function phaseOf(facts: KeyFacts): "setup" | "locked" | "ready" {
  if (!facts.hasIdentity || (facts.holdsKeys && !facts.vaultComplete)) return "setup";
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
    vaultComplete: vault && backup !== null,
    crossSigningReady: ready,
    deviceCrossSigned: device?.crossSigningVerified === true,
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
async function vaultOnServer(client: MatrixClient, userId: string): Promise<boolean> {
  const [defaultKey, ...secrets] = await Promise.all(
    ["m.secret_storage.default_key", ...VAULT_SECRETS].map((type) => accountData(client, userId, type)),
  );
  const keyId = defaultKey?.key;
  if (typeof keyId !== "string" || keyId === "") return false;
  return secrets.every((secret) => {
    const encrypted = secret?.encrypted;
    return typeof encrypted === "object" && encrypted !== null && keyId in encrypted;
  });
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
 * Setup up to the key the person saves: a new key and, for an account with no identity, its signing keys
 * (`setupNewCrossSigning` replaces a pair made here but never uploaded). The first upload needs no approval (MSC3967),
 * so a 401 (another identity exists) fails the step.
 */
export async function makeKey({ crypto }: Keys, hasIdentity: boolean): Promise<GeneratedSecretStorageKey> {
  const key = await crypto.createRecoveryKeyFromPassphrase();
  if (!hasIdentity) {
    await crypto.bootstrapCrossSigning({
      setupNewCrossSigning: true,
      authUploadDeviceSigningKeys: (makeRequest) => makeRequest(null).then(() => undefined),
    });
  }
  return key;
}

/** Setup once the key is saved: a new vault under it and a new backup; true only when both are confirmed. */
export async function storeKey({ crypto, holder }: Keys, key: GeneratedSecretStorageKey): Promise<boolean> {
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
