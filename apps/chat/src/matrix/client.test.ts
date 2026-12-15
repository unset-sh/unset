// openChat's own decisions, on a stand-in client and crypto (the homeserver and the Rust crypto are the unmanaged
// dependencies; the real calls run against Synapse in the end-to-end test). The isolation mode is matrix-js-sdk's own
// class, checked by instance.
import { describe, expect, jest, onTestFinished, test } from "bun:test";
import { EventEmitter } from "node:events";
import { encodeRecoveryKey, OnlySignedDevicesIsolationMode } from "matrix-js-sdk/lib/crypto-api/index.js";
import { ClientEvent, type MatrixClient, MatrixError, SyncState } from "matrix-js-sdk/lib/matrix.js";
import type { ChatSession, ChatState } from "../domain/chat.ts";
import type { ClaimOutcome, SpaceCopyStatus } from "../domain/door.ts";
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
  restoreFails?: boolean;
  /** A key backup on the server; with no value, there is one exactly when there is a vault. */
  backup?: boolean;
  /** Without a vault: a default secret storage key alone, the rest of the vault missing. */
  defaultKey?: boolean;
  /** The ed25519 key the server holds for this device; with no value, the one this browser's store holds. */
  serverKey?: string;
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
    getKeyBackupInfo: () => Promise.resolve((account.backup ?? account.vault) ? { version: "1" } : null),
    isCrossSigningReady: () => Promise.resolve(account.crossSigned),
    getDeviceVerificationStatus: () => Promise.resolve({ crossSigningVerified: account.crossSigned }),
    createRecoveryKeyFromPassphrase: record(
      "createRecoveryKeyFromPassphrase",
      Promise.resolve({ privateKey: new Uint8Array(32), encodedPrivateKey: "EsTc LW2K PGiF wKEo" }),
    ),
    bootstrapCrossSigning: (...args: unknown[]) => {
      calls.push({ name: "bootstrapCrossSigning", args });
      // A new identity's private keys stay in this browser's store.
      account.identity = account.holdsKeys = true;
      return Promise.resolve();
    },
    bootstrapSecretStorage: (...args: unknown[]) => {
      calls.push({ name: "bootstrapSecretStorage", args });
      // The vault and backup are on the server now, and the key signed this device.
      account.vault = account.crossSigned = true;
      return Promise.resolve();
    },
    restoreKeyBackup: (...args: unknown[]) => {
      calls.push({ name: "restoreKeyBackup", args });
      return account.restoreFails ? Promise.reject(new Error("no backup key")) : Promise.resolve({});
    },
    isSecretStorageReady: () => Promise.resolve(account.storedReady ?? true),
    getOwnDeviceKeys: () => Promise.resolve({ ed25519: "OWN", curve25519: "OWN" }),
    getActiveSessionBackupVersion: () =>
      Promise.resolve(account.backupVersion === undefined ? "1" : account.backupVersion),
  };
  const client = Object.assign(emitter, {
    stopClient: record("stopClient", undefined),
    clearStores: record("clearStores", Promise.resolve()),
    initRustCrypto: record("initRustCrypto", Promise.resolve()),
    getCrypto: () => crypto,
    getDeviceId: () => session.deviceId,
    getRooms: () => [],
    downloadKeysForUsers: () =>
      Promise.resolve({
        device_keys: {
          [ME]: { [session.deviceId]: { keys: { [`ed25519:${session.deviceId}`]: account.serverKey ?? "OWN" } } },
        },
      }),
    startClient: () => {
      setTimeout(() => emitter.emit(ClientEvent.Sync, SyncState.Prepared), 0);
      return Promise.resolve();
    },
    setPusher: record("setPusher", Promise.resolve({})),
    // On a prototype, as the real client's is (http-api/fetch.ts): recovery.ts keepingBackups shadows it for a while.
    http: Object.create({
      authedRequest: (method: string, path: string, ...rest: unknown[]) => {
        calls.push({ name: "authedRequest", args: [method, path, ...rest] });
        const type = decodeURIComponent(path.split("/").at(-1) ?? "");
        if (!account.vault && !(account.defaultKey && type === "m.secret_storage.default_key"))
          return Promise.reject(new MatrixError({ errcode: "M_NOT_FOUND" }));
        return Promise.resolve(vaultData(type));
      },
    }) as object,
  });
  return { client: client as unknown as MatrixClient, calls };
}

function options(states: ChatState[], door: Partial<ChatOptions["door"]> = {}): ChatOptions {
  const takenOver = new AbortController();
  onTestFinished(() => takenOver.abort());
  return {
    baseUrl: "https://unset.cc",
    takenOver: takenOver.signal,
    onState: (state) => states.push(state),
    onSignedOut: () => undefined,
    door: {
      claim: () => Promise.resolve<ClaimOutcome>("claimed"),
      release: () => Promise.resolve(),
      interrupted: () => Promise.resolve(),
      archive: () => Promise.resolve(true),
      restart: () => undefined,
      lost: () => undefined,
      renew: () => undefined,
      pushKey: () => Promise.resolve(null),
      logOut: () => Promise.resolve(true),
      names: () => Promise.resolve(null),
      deleteMedia: () => Promise.resolve(true),
      block: () => Promise.resolve(false),
      report: () => Promise.resolve("failed"),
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

  test("a kept device whose store this browser lost is ended, and sign-in runs again for a new one", async () => {
    for (const ended of [true, false]) {
      const states: ChatState[] = [];
      let renewed = 0;
      const { client, calls } = standIn({ ...signed, serverKey: "OLD" });
      const door = { logOut: () => Promise.resolve(ended), renew: () => void renewed++ };
      await openChat(session, options(states, door), () => client);
      expect(calls.some((c) => c.name === "setDeviceIsolationMode")).toBe(false);
      expect(renewed).toBe(ended ? 1 : 0);
      expect(states).toEqual(ended ? [] : [{ kind: "error", code: "unavailable" }]);
    }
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
      shown.save();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(run.claims()).toBe(2);
      expect(run.states.at(-1)?.kind).toBe(done ? "ready" : "error");
      // Released either way: saved when done, given back when it failed, so no other browser waits on it.
      expect(run.released()).toBe(1);
    }
  });
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("setup and unlock states", () => {
  const fresh: Account = { identity: false, holdsKeys: false, vault: false, crossSigned: false };

  test("nothing reaches the server before the key is confirmed: the identity is uploaded at save, before the vault", async () => {
    const states: ChatState[] = [];
    const { client, calls } = standIn({ ...fresh });
    await openChat(session, options(states), () => client);
    const shown = states.at(-1);
    if (shown?.kind !== "save_key") throw new Error("no key shown");
    expect(shown.cancel).toBeUndefined();
    expect(calls.some((c) => c.name === "bootstrapCrossSigning")).toBe(false);
    shown.save();
    await tick();
    const names = calls.map((c) => c.name);
    expect(names.indexOf("bootstrapCrossSigning")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("bootstrapCrossSigning")).toBeLessThan(names.indexOf("bootstrapSecretStorage"));
  });

  test("an account that already has an identity gets no new one at save", async () => {
    const states: ChatState[] = [];
    const { client, calls } = standIn({ identity: true, holdsKeys: true, vault: false, crossSigned: true });
    await openChat(session, options(states), () => client);
    const shown = states.at(-1);
    if (shown?.kind !== "save_key") throw new Error("no key shown");
    shown.save();
    await tick();
    expect(calls.some((c) => c.name === "bootstrapCrossSigning")).toBe(false);
    expect(calls.some((c) => c.name === "bootstrapSecretStorage")).toBe(true);
  });

  test("the box never makes a key: it sends the member to the setup tab", async () => {
    const states: ChatState[] = [];
    let claims = 0;
    const { client, calls } = standIn({ ...fresh });
    await openChat(
      session,
      { ...options(states, { claim: () => (claims++, Promise.resolve("claimed")) }), box: true },
      () => client,
    );
    expect(states.at(-1)?.kind).toBe("setup_prompt");
    expect(claims).toBe(0);
    expect(calls.some((c) => c.name === "createRecoveryKeyFromPassphrase")).toBe(false);
  });

  test("a setup stopped in a browser that is gone: interrupted, reported, no key offered", async () => {
    for (const box of [false, true]) {
      const states: ChatState[] = [];
      let reported = 0;
      const { client, calls } = standIn({ identity: true, holdsKeys: false, vault: false, crossSigned: false });
      const opened = options(states, { interrupted: () => (reported++, Promise.resolve()) });
      await openChat(session, { ...opened, box }, () => client);
      const shown = states.at(-1);
      expect(shown?.kind).toBe("interrupted");
      // No vault and no backup: a tab offers to start again; the box, where setup never runs, does not.
      expect(shown?.kind === "interrupted" && shown.restart !== undefined).toBe(!box);
      expect(reported).toBe(1);
      expect(calls.some((c) => c.name === "createRecoveryKeyFromPassphrase")).toBe(false);
    }
  });

  test("with a vault, part of one, or a backup on the server, an interrupted setup is offered only the lost-everything reset", async () => {
    for (const account of [
      { identity: true, holdsKeys: false, vault: false, crossSigned: false, backup: true },
      { identity: true, holdsKeys: false, vault: true, crossSigned: false, backup: false },
      // A default key without the rest of the vault or a backup.
      { identity: true, holdsKeys: false, vault: false, crossSigned: false, backup: false, defaultKey: true },
    ]) {
      for (const box of [false, true]) {
        const states: ChatState[] = [];
        let hops = 0;
        const { client, calls } = standIn(account);
        const opened = options(states, { lost: () => void hops++ });
        await openChat(session, { ...opened, box, resetEnvelope: "envelope" }, () => client);
        const shown = states.at(-1);
        expect(shown?.kind === "interrupted" && shown.restart).toBeUndefined();
        // The box sends the member to a tab, where "Start over" hops for the erase-key ticket.
        if (shown?.kind === "interrupted") shown.startOver?.();
        expect(hops).toBe(box ? 0 : 1);
        expect(calls.some((c) => c.name === "bootstrapCrossSigning")).toBe(false);
      }
    }
  });

  test("Start setup again hops; back with the reset envelope, a click replaces the identity under the claim, then a fresh key", async () => {
    const states: ChatState[] = [];
    let restarts = 0;
    const claimed: boolean[] = [];
    const { client, calls } = standIn({ identity: true, holdsKeys: false, vault: false, crossSigned: false });
    const door = {
      restart: () => void restarts++,
      lost: () => undefined,
      claim: (takeOver: boolean) => (claimed.push(takeOver), Promise.resolve<ClaimOutcome>("claimed")),
    };
    await openChat(session, options(states, door), () => client);
    const offered = states.at(-1);
    if (offered?.kind !== "interrupted" || offered.restart === undefined) throw new Error("no restart offered");
    expect(offered.confirmed).toBeUndefined();
    offered.restart();
    expect(restarts).toBe(1);
    expect(calls.some((c) => c.name === "bootstrapCrossSigning")).toBe(false);

    const back: ChatState[] = [];
    const again = standIn({ identity: true, holdsKeys: false, vault: false, crossSigned: false });
    await openChat(session, { ...options(back, door), resetEnvelope: "envelope" }, () => again.client);
    // Back with the envelope, nothing is reset until the member clicks.
    const confirmed = back.at(-1);
    if (confirmed?.kind !== "interrupted" || confirmed.restart === undefined) throw new Error("no restart offered");
    expect(confirmed.confirmed).toBe(true);
    expect(again.calls.some((c) => c.name === "bootstrapCrossSigning")).toBe(false);
    expect(claimed).toEqual([]);
    confirmed.restart();
    await tick();
    expect(restarts).toBe(1);
    const reset = again.calls.find((c) => c.name === "bootstrapCrossSigning")?.args[0] as {
      setupNewCrossSigning: boolean;
      authUploadDeviceSigningKeys: (makeRequest: (auth: unknown) => Promise<unknown>) => Promise<void>;
    };
    expect(reset.setupNewCrossSigning).toBe(true);
    // First with no auth, which opens Synapse's UIA session; then the reset stage naming it.
    const sent: unknown[] = [];
    await reset.authUploadDeviceSigningKeys((auth) => {
      sent.push(auth);
      return auth === null ? Promise.reject(new MatrixError({ session: "S1", flows: [] }, 401)) : Promise.resolve({});
    });
    expect(sent).toEqual([
      null,
      {
        type: "org.unset.reset",
        identifier: { type: "m.id.user", user: "aaaaaaaaaaaaaaaaaaaaaaaa" },
        envelope: "envelope",
        session: "S1",
      },
    ]);
    // Any other failure of the first request is the reset's failure.
    const refused = new MatrixError({ errcode: "M_FORBIDDEN" }, 403);
    expect(await reset.authUploadDeviceSigningKeys(() => Promise.reject(refused)).catch((e: unknown) => e)).toBe(
      refused,
    );
    expect(claimed.length).toBeGreaterThanOrEqual(1);
    expect(back.at(-1)?.kind).toBe("save_key");
  });

  test("a reset envelope is used once, and not when the claim is elsewhere", async () => {
    const states: ChatState[] = [];
    const { client, calls } = standIn({ identity: true, holdsKeys: false, vault: false, crossSigned: false });
    const elsewhere = () => Promise.resolve<ClaimOutcome>("elsewhere");
    await openChat(session, { ...options(states, { claim: elsewhere }), resetEnvelope: "envelope" }, () => client);
    const offered = states.at(-1);
    if (offered?.kind !== "interrupted" || offered.restart === undefined) throw new Error("no restart offered");
    offered.restart();
    await tick();
    expect(states.at(-1)?.kind).toBe("setup_elsewhere");
    const seen = states.length;
    offered.restart();
    await tick();
    expect(states).toHaveLength(seen);
    expect(calls.some((c) => c.name === "bootstrapCrossSigning")).toBe(false);
  });

  test("a vault another browser wrote while the key was being saved stops the setup before it writes", async () => {
    const states: ChatState[] = [];
    let released = 0;
    const account: Account = { identity: false, holdsKeys: false, vault: false, crossSigned: false };
    const { client, calls } = standIn(account);
    const door = { release: () => (released++, Promise.resolve()) };
    await openChat(session, options(states, door), () => client);
    const shown = states.at(-1);
    if (shown?.kind !== "save_key") throw new Error("no key shown");
    // Taken over, and finished there: an identity, a vault and a backup are on the server now.
    Object.assign(account, { identity: true, vault: true });
    shown.save();
    await tick();
    expect(states.at(-1)).toEqual({ kind: "error", code: "setup_failed" });
    expect(calls.some((c) => c.name === "bootstrapCrossSigning" || c.name === "bootstrapSecretStorage")).toBe(false);
    expect(released).toBe(1);
  });

  test("the claim is renewed every 30 s; taken over, the key shown is never stored and the page says so", async () => {
    jest.useFakeTimers();
    try {
      // Fake time moves only when told: a little at a time, after the page's pending promises have settled, as a real
      // timer fires only after them.
      const pass = async (ms: number) => {
        for (let i = 0; i < 50; i++) {
          for (let j = 0; j < 20; j++) await Promise.resolve();
          jest.advanceTimersByTime(ms / 50);
        }
        for (let j = 0; j < 20; j++) await Promise.resolve();
      };
      const states: ChatState[] = [];
      const outcomes: ClaimOutcome[] = ["claimed", "claimed", "elsewhere"];
      let claims = 0;
      const { client, calls } = standIn({ identity: false, holdsKeys: false, vault: false, crossSigned: false });
      const claim = () => Promise.resolve(outcomes[claims++] ?? "elsewhere");
      const opening = openChat(session, options(states, { claim }), () => client);
      await pass(50);
      await opening;
      const shown = states.at(-1);
      if (shown?.kind !== "save_key") throw new Error("no key shown");
      expect(claims).toBe(1);
      await pass(30_000);
      expect(claims).toBe(2);
      expect(states.at(-1)?.kind).toBe("save_key");
      await pass(30_000);
      expect(claims).toBe(3);
      expect(states.at(-1)?.kind).toBe("setup_elsewhere");
      await pass(60_000);
      expect(claims).toBe(3);
      // A click on the stale key's button afterwards: claimed again first, refused, nothing written.
      shown.save();
      await pass(100);
      expect(claims).toBe(4);
      expect(calls.some((c) => c.name === "bootstrapSecretStorage" || c.name === "bootstrapCrossSigning")).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test("Set up here instead takes the claim over and shows a fresh key", async () => {
    const states: ChatState[] = [];
    const asked: boolean[] = [];
    const { client } = standIn({ identity: false, holdsKeys: false, vault: false, crossSigned: false });
    const claim = (takeOver: boolean) => (
      asked.push(takeOver),
      Promise.resolve<ClaimOutcome>(takeOver ? "claimed" : "elsewhere")
    );
    await openChat(session, options(states, { claim }), () => client);
    const elsewhere = states.at(-1);
    if (elsewhere?.kind !== "setup_elsewhere") throw new Error("not elsewhere");
    elsewhere.takeOver();
    await tick();
    expect(asked).toEqual([false, true]);
    expect(states.at(-1)?.kind).toBe("save_key");
  });

  async function ready(account: Account = { ...signed }, archived = true) {
    const states: ChatState[] = [];
    let released = 0;
    const run = standIn(account);
    const archive = () => (run.calls.push({ name: "archive", args: [] }), Promise.resolve(archived));
    await openChat(
      session,
      options(states, { release: () => (released++, Promise.resolve()), archive }),
      () => run.client,
    );
    const shown = states.at(-1);
    if (shown?.kind !== "ready") throw new Error("not ready");
    shown.newKey();
    await tick();
    const key = states.at(-1);
    if (key?.kind !== "save_key") throw new Error("no new key shown");
    return { ...run, states, key, released: () => released };
  }

  test("a new key can be cancelled: the old one stays, and the chat comes back", async () => {
    const run = await ready();
    expect(run.key.cancel).toBeDefined();
    run.key.cancel?.();
    await tick();
    expect(run.states.at(-1)?.kind).toBe("ready");
    expect(run.released()).toBe(1);
    expect(run.calls.some((c) => c.name === "bootstrapSecretStorage")).toBe(false);
  });

  test("a new key brings the old backup's history here and archives the old vault, then replaces vault and backup", async () => {
    const run = await ready();
    run.key.save();
    await tick();
    const names = run.calls.map((c) => c.name);
    expect(names.indexOf("restoreKeyBackup")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("restoreKeyBackup")).toBeLessThan(names.indexOf("bootstrapSecretStorage"));
    // The door archives; the page never writes the archive itself.
    expect(names.indexOf("archive")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("archive")).toBeLessThan(names.indexOf("bootstrapSecretStorage"));
    expect(run.calls.some((c) => c.name === "authedRequest" && c.args[0] === "PUT")).toBe(false);
    expect(names).not.toContain("bootstrapCrossSigning");
    expect(run.states.at(-1)?.kind).toBe("ready");
  });

  test("when the door cannot archive the vault, nothing is replaced", async () => {
    const run = await ready({ ...signed }, false);
    run.key.save();
    await tick();
    expect(run.calls.some((c) => c.name === "bootstrapSecretStorage")).toBe(false);
    expect(run.states.at(-1)).toEqual({ kind: "error", code: "setup_failed" });
  });

  test("when the history cannot be brought here, nothing is replaced", async () => {
    const run = await ready({ ...signed, restoreFails: true });
    run.key.save();
    await tick();
    expect(run.calls.some((c) => c.name === "bootstrapSecretStorage")).toBe(false);
    expect(run.states.at(-1)).toEqual({ kind: "error", code: "setup_failed" });
  });
});

describe("the key copy in the member's space", () => {
  /** A ready or locked browser whose store holds `held` room keys, and a door whose space says `status`. */
  function copying(account: Account, held: number, status: Partial<SpaceCopyStatus>) {
    const { client, calls } = standIn(account);
    const crypto = client.getCrypto() as unknown as Record<string, unknown>;
    let restoring: () => void = () => undefined;
    Object.assign(crypto, {
      getSessionBackupPrivateKey: () => Promise.resolve(new Uint8Array(32).fill(1)),
      getBackupDecryptor: () => Promise.resolve({ free: () => undefined }),
      exportRoomKeysAsJson: () => (
        calls.push({ name: "export", args: [] }),
        Promise.resolve(JSON.stringify(Array(held).fill({})))
      ),
      // The unlock's restore from the server's backup, held open until the test lets it finish.
      restoreKeyBackup: () => new Promise((resolve) => (restoring = () => resolve({}))),
      getUserDeviceInfo: () => Promise.resolve(new Map()),
      loadSessionBackupPrivateKeyFromSecretStorage: () => Promise.resolve(),
      checkKeyBackupAndEnable: () => Promise.resolve((account.crossSigned = true)),
    });
    Object.assign(client, {
      secretStorage: { getKey: () => Promise.resolve(["K", {}]), checkKey: () => Promise.resolve(true) },
    });
    const saved: number[] = [];
    const states: ChatState[] = [];
    const door = {
      spaceCopy: {
        status: () => Promise.resolve({ writable: true, savedAt: null, keyCount: null, ...status }),
        save: (_file: Uint8Array, keyCount: number) => Promise.resolve(Boolean(saved.push(keyCount))),
        read: () => Promise.resolve(null),
      },
    };
    return { client, calls, states, saved, door, restore: () => restoring() };
  }
  const exported = (calls: { name: string }[]) => calls.filter((c) => c.name === "export").length;

  test("a session that may not write one exports nothing and asks the member to sign in again", async () => {
    const run = copying(signed, 3, { writable: false });
    await openChat(session, options(run.states, run.door), () => run.client);
    await tick();
    expect([exported(run.calls), run.saved.length]).toEqual([0, 0]);
    expect(run.states.at(-1)).toMatchObject({ kind: "ready", copySignIn: true });
  });

  test("a browser holding fewer keys than the copy in the space leaves it; as many or more replaces it", async () => {
    const fewer = copying(signed, 2, { keyCount: 5 });
    await openChat(session, options(fewer.states, fewer.door), () => fewer.client);
    await tick();
    expect([exported(fewer.calls), fewer.saved]).toEqual([1, []]);
    const more = copying(signed, 5, { keyCount: 5 });
    await openChat(session, options(more.states, more.door), () => more.client);
    await tick();
    expect(more.saved).toEqual([5]);
  });

  test("the first copy after an unlock waits for the restore from the server's backup", async () => {
    const run = copying({ ...signed, crossSigned: false }, 4, {});
    await openChat(session, options(run.states, run.door), () => run.client);
    const locked = run.states.at(-1);
    if (locked?.kind !== "locked") throw new Error("not locked");
    expect(await locked.unlock(encodeRecoveryKey(new Uint8Array(32).fill(2)) ?? "")).toBe("unlocked");
    await tick();
    expect(run.states.at(-1)?.kind).toBe("ready");
    expect(exported(run.calls)).toBe(0);
    run.restore();
    await tick();
    expect(run.saved).toEqual([4]);
  });
});
