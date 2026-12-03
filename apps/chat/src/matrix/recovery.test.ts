import { expect, test } from "bun:test";
import { encodeBase64 } from "matrix-js-sdk/lib/base64.js";
import { decodeRecoveryKey, encodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/index.js";
import type { MatrixClient } from "matrix-js-sdk/lib/matrix.js";
import { calculateKeyCheck, ServerSideSecretStorageImpl } from "matrix-js-sdk/lib/secret-storage.js";
import encryptAESSecretStorageItem from "matrix-js-sdk/lib/utils/encryptAESSecretStorageItem.js";
import {
  type KeyFacts,
  type Keys,
  phaseOf,
  restoreSpaceCopy,
  sameVault,
  SPACE_COPY_MAX_BYTES,
  spaceCopy,
  unlock,
} from "./recovery.ts";

const none: KeyFacts = {
  hasIdentity: false,
  holdsKeys: false,
  vaultComplete: false,
  crossSigningReady: false,
  deviceCrossSigned: false,
  restartable: true,
  defaultKey: null,
  backupVersion: null,
};

test("a setup's vault facts change with the identity, the vault key or the backup, nothing else", () => {
  expect(sameVault(none, { ...none, crossSigningReady: true, holdsKeys: true })).toBe(true);
  expect(sameVault(none, { ...none, hasIdentity: true })).toBe(false);
  expect(sameVault(none, { ...none, defaultKey: "K" })).toBe(false);
  expect(sameVault({ ...none, defaultKey: "K" }, { ...none, defaultKey: "L" })).toBe(false);
  expect(sameVault(none, { ...none, backupVersion: "1" })).toBe(false);
});

test("which screen the account's key facts lead to", () => {
  expect(phaseOf(none)).toBe("setup");
  // This browser left half-way: it holds the keys, but the vault or backup is not complete.
  expect(
    phaseOf({ ...none, hasIdentity: true, holdsKeys: true, crossSigningReady: true, deviceCrossSigned: true }),
  ).toBe("setup");
  // A setup stopped between the identity and the vault, in a browser that is gone: nothing here can finish it.
  expect(phaseOf({ ...none, hasIdentity: true })).toBe("interrupted");
  // Another browser of the account: locked until the key signs this device.
  expect(phaseOf({ ...none, hasIdentity: true, vaultComplete: true })).toBe("locked");
  expect(phaseOf({ ...none, hasIdentity: true, vaultComplete: true, crossSigningReady: true })).toBe("locked");
  expect(
    phaseOf({ ...none, hasIdentity: true, vaultComplete: true, crossSigningReady: true, deviceCrossSigned: true }),
  ).toBe("ready");
});

test("a key that does not decode is wrong, and nothing is asked of the server", async () => {
  expect(() => decodeRecoveryKey("not a key")).toThrow();
  const keys = { client: {} as MatrixClient } as Keys;
  expect(await unlock(keys, "@a:unset.cc", "not a key")).toBe("wrong_key");
});

/** A member's vault and backup key as the server and an unlocked browser hold them, with the SDK's own formats. */
async function unlockedBrowser(roomKeys: string) {
  const recoveryKey = crypto.getRandomValues(new Uint8Array(32));
  const backupKey = crypto.getRandomValues(new Uint8Array(32));
  const accountData: Record<string, unknown> = {
    "m.secret_storage.default_key": { key: "K1" },
    "m.secret_storage.key.K1": {
      algorithm: "m.secret_storage.v1.aes-hmac-sha2",
      ...(await calculateKeyCheck(recoveryKey)),
    },
    "m.megolm_backup.v1": {
      encrypted: { K1: await encryptAESSecretStorageItem(encodeBase64(backupKey), recoveryKey, "m.megolm_backup.v1") },
    },
  };
  const imported: string[] = [];
  const client = {
    http: {
      authedRequest: (_method: string, path: string) =>
        Promise.resolve(accountData[decodeURIComponent(path.split("/").at(-1) ?? "")] ?? null),
    },
    secretStorage: new ServerSideSecretStorageImpl({} as never, {}),
  } as unknown as MatrixClient;
  const keys = {
    client,
    crypto: {
      getSessionBackupPrivateKey: () => Promise.resolve(backupKey),
      getKeyBackupInfo: () => Promise.resolve({ version: "1" }),
      getBackupDecryptor: () => Promise.resolve({ free: () => undefined }),
      exportRoomKeysAsJson: () => Promise.resolve(roomKeys),
      importRoomKeysAsJson: (json: string) => Promise.resolve(void imported.push(json)),
    },
  } as unknown as Keys;
  return { keys, imported, typed: encodeRecoveryKey(recoveryKey) ?? "" };
}

test("the space copy opens with the recovery key alone and gives back the exported room keys", async () => {
  const exported = JSON.stringify([{ room_id: "!r:unset.cc", session_id: "s", session_key: "k" }]);
  const { keys, imported, typed } = await unlockedBrowser(exported);
  const copy = await spaceCopy(keys, "@a:unset.cc");
  if (copy === null) throw new Error("no copy");
  const { file, keyCount } = copy;
  expect(keyCount).toBe(1);
  expect(new TextDecoder().decode(file)).not.toContain("session_key");
  expect(await restoreSpaceCopy(keys, file, typed)).toBe("unlocked");
  expect(imported).toEqual([exported]);
});

test("another recovery key, a broken file or one past the upload limit reads nothing", async () => {
  const { keys, imported } = await unlockedBrowser("[]");
  const file = (await spaceCopy(keys, "@a:unset.cc"))?.file;
  if (file === undefined) throw new Error("no copy");
  const other = encodeRecoveryKey(crypto.getRandomValues(new Uint8Array(32))) ?? "";
  expect(await restoreSpaceCopy(keys, file, other)).toBe("wrong_key");
  expect(await restoreSpaceCopy(keys, file, "not a key")).toBe("wrong_key");
  expect(await restoreSpaceCopy(keys, new TextEncoder().encode("{"), other)).toBe("failed");
  expect(imported).toEqual([]);
  const huge = await unlockedBrowser(JSON.stringify(["x".repeat(SPACE_COPY_MAX_BYTES)]));
  expect(await spaceCopy(huge.keys, "@a:unset.cc")).toBeNull();
});
