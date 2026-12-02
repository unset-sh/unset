// openChat's own decisions, on a stand-in client and crypto (the homeserver and the Rust crypto are the unmanaged
// dependencies; the real calls run against Synapse in the end-to-end test). The isolation mode is matrix-js-sdk's own
// class, checked by instance.
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { OnlySignedDevicesIsolationMode } from "matrix-js-sdk/lib/crypto-api/index.js";
import { ClientEvent, type MatrixClient, MatrixError, SyncState } from "matrix-js-sdk/lib/matrix.js";
import type { ChatSession, ChatState } from "../core/chat.ts";
import type { ClaimOutcome } from "../core/door.ts";
import { type ChatOptions, openChat } from "./client.ts";

const ME = "@aaaaaaaaaaaaaaaaaaaaaaaa:unset.cc";
const session: ChatSession = {
  accessToken: "token",
  userId: ME,
  deviceId: "ABCDEFGHIJKLMNOP",
  expiresAtMs: 0,
  storageKey: new Uint8Array(32),
  newDevice: false,
};

type Account = {
  identity: boolean;
  holdsKeys: boolean;
  vault: boolean;
  crossSigned: boolean;
  storedReady?: boolean;
  backupVersion?: string | null;
};

/** A client and crypto that answer as an account in the state `account` describes, and record what they were asked. */
function standIn(account: Account) {
  const calls: { name: string; args: unknown[] }[] = [];
  const record =
    <T>(name: string, value: T) =>
    (...args: unknown[]) => {
      calls.push({ name, args });
      return value;
    };
  const emitter = new EventEmitter();
  const vaultData = (type: string) =>
    type === "m.secret_storage.default_key" ? { key: "K" } : { encrypted: { K: {} } };
  const crypto = {
    setDeviceIsolationMode: record("setDeviceIsolationMode", undefined),
    userHasCrossSigningKeys: () => Promise.resolve(account.identity),
    getCrossSigningStatus: () =>
      Promise.resolve({
        privateKeysCachedLocally: {
          masterKey: account.holdsKeys,
          selfSigningKey: account.holdsKeys,
          userSigningKey: account.holdsKeys,
        },
      }),
    getKeyBackupInfo: () => Promise.resolve(account.vault ? { version: "1" } : null),
    isCrossSigningReady: () => Promise.resolve(account.crossSigned),
    getDeviceVerificationStatus: () => Promise.resolve({ crossSigningVerified: account.crossSigned }),
    createRecoveryKeyFromPassphrase: record(
      "createRecoveryKeyFromPassphrase",
      Promise.resolve({ privateKey: new Uint8Array(32), encodedPrivateKey: "EsTc LW2K PGiF wKEo" }),
    ),
    bootstrapCrossSigning: record("bootstrapCrossSigning", Promise.resolve()),
    bootstrapSecretStorage: record("bootstrapSecretStorage", Promise.resolve()),
    isSecretStorageReady: () => Promise.resolve(account.storedReady ?? true),
    getActiveSessionBackupVersion: () =>
      Promise.resolve(account.backupVersion === undefined ? "1" : account.backupVersion),
  };
  const client = Object.assign(emitter, {
    stopClient: record("stopClient", undefined),
    clearStores: record("clearStores", Promise.resolve()),
    initRustCrypto: record("initRustCrypto", Promise.resolve()),
    getCrypto: () => crypto,
    getDeviceId: () => session.deviceId,
    startClient: () => {
      setTimeout(() => emitter.emit(ClientEvent.Sync, SyncState.Prepared), 0);
      return Promise.resolve();
    },
    setPusher: record("setPusher", Promise.resolve({})),
    http: {
      authedRequest: (_method: string, path: string) => {
        const type = decodeURIComponent(path.split("/").at(-1) ?? "");
        if (!account.vault) return Promise.reject(new MatrixError({ errcode: "M_NOT_FOUND" }));
        return Promise.resolve(vaultData(type));
      },
    },
  });
  return { client: client as unknown as MatrixClient, calls };
}

function options(states: ChatState[], door: Partial<ChatOptions["door"]> = {}): ChatOptions {
  return {
    baseUrl: "https://unset.cc",
    takenOver: new AbortController().signal,
    onState: (state) => states.push(state),
    onSignedOut: () => undefined,
    door: {
      claim: () => Promise.resolve<ClaimOutcome>("claimed"),
      release: () => Promise.resolve(),
      pushKey: () => Promise.resolve(null),
      logOut: () => Promise.resolve(true),
      names: () => Promise.resolve(null),
      ...door,
    },
    openWith: null,
    seen: () => true,
  };
}

const signed: Account = { identity: true, holdsKeys: true, vault: true, crossSigned: true };

describe("openChat", () => {
  test("the client shares and takes keys only with cross-signed devices", async () => {
    const { client, calls } = standIn(signed);
    await openChat(session, options([]), () => client);
    const modes = calls.filter((c) => c.name === "setDeviceIsolationMode").map((c) => c.args[0]);
    expect(modes).toHaveLength(1);
    expect(modes[0]).toBeInstanceOf(OnlySignedDevicesIsolationMode);
    expect(calls.find((c) => c.name === "initRustCrypto")?.args[0]).toMatchObject({
      cryptoDatabasePrefix: `unset-chat:${ME}`,
    });
  });

  test("a browser that is not cross-signed is locked: the unlock, and no conversations", async () => {
    const states: ChatState[] = [];
    const { client } = standIn({ ...signed, holdsKeys: false, crossSigned: false });
    await openChat(session, options(states), () => client);
    const last = states.at(-1);
    expect(last?.kind).toBe("locked");
    expect(last).not.toHaveProperty("conversations");
    expect(states.some((s) => s.kind === "ready")).toBe(false);
  });

  test("a cross-signed browser is ready", async () => {
    const states: ChatState[] = [];
    const { client } = standIn(signed);
    await openChat(session, options(states), () => client);
    expect(states.at(-1)?.kind).toBe("ready");
  });

  test("a device new to this browser wipes the account's stores before it opens them", async () => {
    const { client, calls } = standIn(signed);
    await openChat({ ...session, newDevice: true }, options([]), () => client);
    const names = calls.map((c) => c.name);
    expect(names.indexOf("clearStores")).toBeLessThan(names.indexOf("initRustCrypto"));
    expect(calls.find((c) => c.name === "clearStores")?.args[0]).toEqual({ cryptoDatabasePrefix: `unset-chat:${ME}` });
  });

  test("log out ends the device at the door, then clears this account's stores", async () => {
    const { client, calls } = standIn(signed);
    const chat = await openChat(session, options([]), () => client);
    expect(await chat.logOut()).toBe(true);
    expect(calls.filter((c) => c.name === "clearStores").map((c) => c.args[0])).toEqual([
      { cryptoDatabasePrefix: `unset-chat:${ME}` },
    ]);
  });

  test("when the door cannot end the device, nothing is cleared", async () => {
    const { client, calls } = standIn(signed);
    const chat = await openChat(session, options([], { logOut: () => Promise.resolve(false) }), () => client);
    expect(await chat.logOut()).toBe(false);
    expect(calls.some((c) => c.name === "clearStores")).toBe(false);
  });
});

describe("recovery-key setup", () => {
  const fresh: Account = { identity: false, holdsKeys: false, vault: false, crossSigned: false };

  async function setUp(account: Account, claim: () => Promise<ClaimOutcome> = () => Promise.resolve("claimed")) {
    const states: ChatState[] = [];
    let claims = 0;
    let released = 0;
    const { client, calls } = standIn(account);
    await openChat(
      session,
      options(states, {
        claim: () => (claims++, claim()),
        release: () => (released++, Promise.resolve()),
      }),
      () => client,
    );
    return { states, calls, claims: () => claims, released: () => released, account };
  }

  test("runs under the claim, and shows the key before anything is stored", async () => {
    const run = await setUp({ ...fresh });
    expect(run.claims()).toBe(1);
    const shown = run.states.at(-1);
    expect(shown?.kind).toBe("save_key");
    expect(run.calls.some((c) => c.name === "bootstrapSecretStorage")).toBe(false);
  });

  test("another browser's live claim stops it with nothing made", async () => {
    const run = await setUp({ ...fresh }, () => Promise.resolve("elsewhere"));
    expect(run.states.at(-1)?.kind).toBe("setup_elsewhere");
    expect(run.calls.some((c) => c.name === "createRecoveryKeyFromPassphrase")).toBe(false);
  });

  test("is done only when the vault is ready and a backup is active", async () => {
    for (const [ready, version, done] of [
      [true, "1", true],
      [false, "1", false],
      [true, null, false],
    ] as const) {
      const run = await setUp({ ...fresh, storedReady: ready, backupVersion: version });
      const shown = run.states.at(-1);
      if (shown?.kind !== "save_key") throw new Error("no key shown");
      // The store re-reads the account: once written, it is set up and signed here.
      Object.assign(run.account, { identity: true, holdsKeys: true, vault: true, crossSigned: true });
      shown.save();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(run.claims()).toBe(2);
      expect(run.states.at(-1)?.kind).toBe(done ? "ready" : "error");
      expect(run.released()).toBe(done ? 1 : 0);
    }
  });
});
