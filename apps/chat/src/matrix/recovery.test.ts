import { expect, test } from "bun:test";
import { decodeRecoveryKey } from "matrix-js-sdk/lib/crypto-api/index.js";
import type { MatrixClient } from "matrix-js-sdk/lib/matrix.js";
import { type KeyFacts, type Keys, phaseOf, sameVault, unlock } from "./recovery.ts";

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
