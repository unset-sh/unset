// The OAuth client's state and session stores against real Postgres, connected
// as `backend`. What they store is sealed, bound to its row, and read back only before it expires; a row that does not
// open is deleted and reads as missing.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { LogEvent, LogFields, Logger } from "../../shared/log/index.ts";
import { createJweSealer, parseKeyring } from "@unset-sh/seal";
import {
  createOAuthSessionStore,
  createOAuthStateStore,
  grantsOlderThan,
  grantTried,
  oauthSessionExists,
} from "./oauth-stores.ts";
import { createErasedMembers } from "./erased-members.ts";
import { type Pool, sqlstateOf } from "./pool.ts";
import { createReplacedGrantStore } from "./replaced-grants.ts";
import { signedInAs, signUp } from "./test-account.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());

const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createJweSealer(keyring);

const silent: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  logError: () => undefined,
};

const DID_A = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const DID_B = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
type Saved = { authMethod: { method: "private_key_jwt"; kid: string } | { method: "none" }; tokenSet: { a: string } };

function setup(pool: Pool = backend) {
  const logged: { event: LogEvent; fields: LogFields }[] = [];
  const record = (event: LogEvent, fields: LogFields = {}) => {
    logged.push({ event, fields });
  };
  const log: Logger = { info: record, warn: record, error: record, logError: () => undefined };
  return {
    state: createOAuthStateStore<{ verifier: string }>({ pool, sealer, log }),
    session: createOAuthSessionStore<Saved>({ pool, sealer, log }),
    logged,
  };
}

/** Runs `text` as the superuser, as an operator or an attacker with a dump would; rows as `a|b` lines. */
const admin = (text: string) => postgres.sql(database, text);

describe("oauth stores", () => {
  test("storing a grant leaves the erased list alone: only a finished sign-in takes an account off it", async () => {
    const { session } = setup();
    const DID_C = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
    await admin(`INSERT INTO app.erased_member (did) VALUES ('${DID_C}')`);
    await session.set(DID_C, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "new" } });
    expect(await admin(`SELECT count(*) FROM app.erased_member WHERE did = '${DID_C}'`)).toBe("1");
    await admin(`DELETE FROM app.erased_member WHERE did = '${DID_C}'`);
  });

  test("stores_sealed_at_rest", async () => {
    const { state, session } = setup();
    const verifier = "pkce-verifier-that-must-never-be-stored-in-clear";
    await state.set("state-1", { verifier });
    await session.set(DID_A, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: verifier } });
    const stateRow = await admin("SELECT sealed, jwe FROM app.oauth_state WHERE key = 'state-1'");
    const sessionRow = await admin(`SELECT sealed, jwe FROM app.oauth_session WHERE did = '${DID_A}'`);
    for (const row of [stateRow, sessionRow])
      expect(row).toMatch(/^s1\.jwe\.[0-9a-f-]{36}\.x\.x\.x\|[\w-]+\.\.[\w.-]+$/);
    expect(stateRow).not.toContain(verifier);
    expect(sessionRow).not.toContain(verifier);
    expect(await state.get("state-1")).toEqual({ verifier });
    expect((await session.get(DID_A))?.tokenSet).toEqual({ a: verifier });
  });

  test("stores_aad_binding", async () => {
    const { session, logged } = setup();
    await session.set(DID_A, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "a" } });
    await session.set(DID_B, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "b" } });
    // A dump edited to give B's token set to A, and A's to B: each value is bound to its own DID, so neither opens.
    await admin(
      "UPDATE app.oauth_session s SET jwe = o.jwe FROM app.oauth_session o " +
        `WHERE (s.did = '${DID_A}' AND o.did = '${DID_B}') OR (s.did = '${DID_B}' AND o.did = '${DID_A}')`,
    );
    await expect(session.get(DID_A)).rejects.toMatchObject({ code: "store.unavailable" });
    await expect(session.get(DID_B)).rejects.toMatchObject({ code: "store.unavailable" });
    expect(await admin(`SELECT count(*) FROM app.oauth_session WHERE did IN ('${DID_A}', '${DID_B}')`)).toBe("2");
    expect(logged.filter((line) => line.event === "oauth.unseal_failed")).toEqual([
      { event: "oauth.unseal_failed", fields: { kind: "session" } },
      { event: "oauth.unseal_failed", fields: { kind: "session" } },
    ]);
  });

  test("stores_expiry", async () => {
    const { state } = setup();
    await state.set("state-old", { verifier: "v" });
    await admin("UPDATE app.oauth_state SET expires_at = now() - interval '1 second' WHERE key = 'state-old'");
    expect(await state.get("state-old")).toBeUndefined();
    await state.set("state-new", { verifier: "v" });
    const left = Number(
      await admin("SELECT extract(epoch FROM expires_at - now())::int FROM app.oauth_state WHERE key = 'state-new'"),
    );
    expect(left).toBeGreaterThan(590);
    expect(left).toBeLessThanOrEqual(600);
    // An abandoned login never reaches del; the hourly sweep removes it and keeps the live one.
    expect(await state.sweep()).toBe(1);
    expect(await admin("SELECT key FROM app.oauth_state WHERE key IN ('state-old', 'state-new')")).toBe("state-new");
  });

  test("replica_sweeps_delete_expired_state_once_and_preserve_live_state", async () => {
    const { state } = setup();
    await state.set("sweep-expired", { verifier: "old" });
    await state.set("sweep-live", { verifier: "live" });
    await admin("UPDATE app.oauth_state SET expires_at = now() - interval '1 second' WHERE key = 'sweep-expired'");
    const counts = await Promise.all([state.sweep(), setup().state.sweep()]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await state.sweep()).toBe(0);
    expect(await state.get("sweep-live")).toEqual({ verifier: "live" });
  });

  test("sweep_past_its_deadline_preserves_expired_rows", async () => {
    const { state } = setup();
    await state.set("sweep-aborted", { verifier: "old" });
    await admin("UPDATE app.oauth_state SET expires_at = now() - interval '1 second' WHERE key = 'sweep-aborted'");
    await expect(state.sweep({ signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "store.deadline" });
    expect(await admin("SELECT key FROM app.oauth_state WHERE key = 'sweep-aborted'")).toBe("sweep-aborted");
    await state.del("sweep-aborted");
  });

  test("sweep_cancels_a_query_waiting_for_a_database_lock", async () => {
    const { state } = setup();
    await state.set("sweep-blocked", { verifier: "old" });
    await admin("UPDATE app.oauth_state SET expires_at = now() - interval '1 second' WHERE key = 'sweep-blocked'");
    const locker = await backend.reserve();
    await locker.unsafe("BEGIN");
    await locker.unsafe("LOCK TABLE app.oauth_state IN ACCESS EXCLUSIVE MODE");
    // Release even on the old implementation, which ignores the signal, so a failed test cannot strand a lock.
    const unlocked = Bun.sleep(250).then(() => locker.unsafe("ROLLBACK"));
    try {
      await expect(state.sweep({ signal: AbortSignal.timeout(50) })).rejects.toMatchObject({ code: "store.deadline" });
    } finally {
      await unlocked;
      await locker.release();
    }
    expect(await admin("SELECT key FROM app.oauth_state WHERE key = 'sweep-blocked'")).toBe("sweep-blocked");
    await state.del("sweep-blocked");
  });

  test("of two takes at once, one gets the state and it is gone", async () => {
    const [one, two] = [setup().state, setup().state];
    await one.set("state-taken", { verifier: "v" });
    const taken = await Promise.all([one.take("state-taken"), two.take("state-taken")]);
    expect(taken.filter((value) => value !== undefined)).toEqual([{ verifier: "v" }]);
    expect(await one.get("state-taken")).toBeUndefined();
  });

  test("a grant renewed after the key ring changed keeps what it holds, and no longer needs the old key", async () => {
    const [old, fresh] = [Buffer.alloc(32, 1).toString("base64"), Buffer.alloc(32, 2).toString("base64")];
    const under = (active: string, keys: Record<string, string>) => {
      const ring = parseKeyring(JSON.stringify({ active, keys }));
      if (ring === undefined) throw new Error("test keyring did not parse");
      return createOAuthSessionStore<Saved & { dpopJwk: unknown }>({
        pool: backend,
        sealer: createJweSealer(ring),
        log: silent,
      });
    };
    const did = "did:plc:gggggggggggggggggggggggg";
    const dpopJwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
    await under("k1", { k1: old }).set(did, { authMethod: { method: "none" }, tokenSet: { a: "1" }, dpopJwk });

    const both = under("k2", { k1: old, k2: fresh });
    const read = await both.get(did);
    if (read === undefined) throw new Error("the grant is gone");
    await both.renew(did, [both.versionOf(read) ?? ""], { ...read, tokenSet: { a: "2" } });

    expect(await under("k2", { k2: fresh }).get(did)).toMatchObject({ tokenSet: { a: "2" }, dpopJwk });
  });

  test("an expired state is not taken", async () => {
    const { state } = setup();
    await state.set("state-late", { verifier: "v" });
    await admin("UPDATE app.oauth_state SET expires_at = now() - interval '1 second' WHERE key = 'state-late'");
    expect(await state.take("state-late")).toBeUndefined();
    // The tests of the sweep count every expired row there is.
    await state.sweep();
  });

  test("stores_client_kid_recorded", async () => {
    const { session } = setup();
    await session.set(DID_A, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "1" } });
    await session.set(DID_A, { authMethod: { method: "private_key_jwt", kid: "B" }, tokenSet: { a: "2" } });
    expect(await admin(`SELECT client_kid FROM app.oauth_session WHERE did = '${DID_A}'`)).toBe("B");
    expect((await session.get(DID_A))?.tokenSet).toEqual({ a: "2" });
  });

  test("a write or delete that names the versions it knows leaves alone a grant stored since", async () => {
    const [mine, other] = [setup().session, setup().session];
    const did = "did:plc:ffffffffffffffffffffffff";
    const grant = (a: string): Saved => ({ authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a } });
    const stored = async () => (await other.get(did))?.tokenSet.a;

    await signUp(admin, did);
    const admission = await signedInAs(admin, did);
    // Nothing was stored when this sign-in looked, and another one came first.
    await other.set(did, grant("first"));
    await expect(mine.setOver(did, undefined, grant("late"), admission)).rejects.toMatchObject({
      code: "store.superseded",
    });
    expect(await stored()).toBe("first");

    const [first, read] = [await mine.replaceable(did), await mine.current(did)];
    if (first === undefined || read === undefined) throw new Error("no grant stored");
    await mine.setOver(did, first, grant("second"), admission);
    expect(await stored()).toBe("second");

    // What it read is gone by now: neither a sign-in, a renewal nor a delete may touch the grant that replaced it.
    await expect(mine.setOver(did, first, grant("late"), admission)).rejects.toMatchObject({
      code: "store.superseded",
    });
    await expect(mine.renew(did, [read], grant("late"))).rejects.toMatchObject({ code: "store.superseded" });
    await mine.delKnown(did, [read]);
    expect(await stored()).toBe("second");

    const latest = await mine.current(did);
    if (latest === undefined) throw new Error("no grant stored");
    await mine.delKnown(did, [latest]);
    expect(await stored()).toBeUndefined();
    // A renewal brings nothing back after a sign-out.
    await expect(mine.renew(did, [latest], grant("late"))).rejects.toMatchObject({ code: "store.superseded" });
    expect(await stored()).toBeUndefined();
  });

  test("a replaced grant opens for the member it was, and not once its row names another", async () => {
    const { session } = setup();
    const [mine, other] = ["did:plc:kkkkkkkkkkkkkkkkkkkkkkkk", "did:plc:llllllllllllllllllllllll"] as Did[] as [
      Did,
      Did,
    ];
    const grant = (a: string): Saved => ({ authMethod: { method: "none" }, tokenSet: { a } });
    await signUp(admin, mine);
    const admission = await signedInAs(admin, mine);
    await session.setOver(mine, undefined, grant("old"), admission);
    await session.setOver(mine, await session.replaceable(mine), grant("new"), admission);
    const replaced = createReplacedGrantStore<Saved>({ pool: backend, sealer, log: silent });
    expect(await (await replaced.of(mine))[0]?.open()).toEqual(grant("old"));
    await admin(`UPDATE app.replaced_grant SET did = '${other}' WHERE did = '${mine}'`);
    const moved = (await replaced.of(other))[0];
    if (moved === undefined) throw new Error("no replaced grant");
    await expect(moved.open()).rejects.toMatchObject({ code: "store.unavailable" });
    await replaced.ended(moved.id);
  });

  test("what an earlier release stored is not read: a started sign-in is over, a grant stays until a new one replaces it", async () => {
    const { state, session } = setup();
    const did = "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh";
    const grant: Saved = { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "new" } };
    await admin(
      `INSERT INTO app.oauth_state (key, sealed, expires_at) VALUES ('state-s1', 's1.k1.x', now() + interval '5 minutes');
       INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'A', now())`,
    );
    expect(await state.get("state-s1")).toBeUndefined();
    expect(await state.take("state-s1")).toBeUndefined();
    await expect(session.get(did)).rejects.toMatchObject({ code: "store.old_format" });
    expect(await session.current(did)).toBe("s1.k1.x");

    await signUp(admin, did);
    const admission = await signedInAs(admin, did);
    const old = await session.replaceable(did);
    expect(old).toEqual({ version: "s1.k1.x", value: undefined });
    await session.setOver(did, old, grant, admission);
    expect(await session.get(did)).toEqual(grant);
    // Nothing to end at the member's server: what the old row held is not known.
    expect(await admin(`SELECT count(*) FROM app.replaced_grant WHERE did = '${did}'`)).toBe("0");
  });

  test("a row an earlier release wrote over this one's is not read as the grant from before", async () => {
    const { session } = setup();
    const did = "did:plc:iiiiiiiiiiiiiiiiiiiiiiii";
    await session.set(did, { authMethod: { method: "none" }, tokenSet: { a: "before" } });
    await admin(`UPDATE app.oauth_session SET sealed = 's1.k1.x' WHERE did = '${did}'`);
    await expect(session.get(did)).rejects.toMatchObject({ code: "store.old_format" });
  });

  test("a grant that does not open is handed over as it is stored, whether the key is missing or wrong, and stays until then", async () => {
    const did = "did:plc:jjjjjjjjjjjjjjjjjjjjjjjj";
    const { session } = setup();
    await session.set(did, { authMethod: { method: "none" }, tokenSet: { a: "kept" } });
    const jwe = await admin(`SELECT jwe FROM app.oauth_session WHERE did = '${did}'`);
    for (const [kid, reason] of [
      ["k1", "unreadable"],
      ["k2", "key_missing"],
    ] as const) {
      const ring = parseKeyring(
        JSON.stringify({ active: kid, keys: { [kid]: Buffer.alloc(32, 9).toString("base64") } }),
      );
      if (ring === undefined) throw new Error("test keyring did not parse");
      const other = createOAuthSessionStore<Saved>({ pool: backend, sealer: createJweSealer(ring), log: silent });
      expect(await other.replaceable(did)).toMatchObject({ value: undefined, unopened: { jwe, reason } });
      await expect(other.get(did)).rejects.toMatchObject({ code: "store.unavailable" });
    }
    expect((await session.get(did))?.tokenSet).toEqual({ a: "kept" });
  });

  test("stores_del", async () => {
    const { state, session } = setup();
    await state.set("state-del", { verifier: "v" });
    await session.set(DID_B, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "x" } });
    await state.del("state-del");
    await session.del(DID_B);
    expect(await state.get("state-del")).toBeUndefined();
    expect(await session.get(DID_B)).toBeUndefined();
  });

  test("session_exists_follows_the_row", async () => {
    const { session } = setup();
    const did = "did:plc:cccccccccccccccccccccccc";
    expect(await oauthSessionExists(backend, did)).toBe(false);
    await session.set(did, { authMethod: { method: "private_key_jwt", kid: "A" }, tokenSet: { a: "x" } });
    expect(await oauthSessionExists(backend, did)).toBe(true);
    expect(await oauthSessionExists(backend, DID_A.replace(/a$/, "z"))).toBe(false);
    await session.del(did);
    expect(await oauthSessionExists(backend, did)).toBe(false);
  });
});

/** What `work` failed with. */
const failureOf = (work: () => Promise<unknown>): Promise<unknown> =>
  work().then(
    () => undefined,
    (error: unknown) => error,
  );

describe("a started sign-in", () => {
  beforeEach(() => postgres.empty(database));
  afterEach(() => postgres.empty(database));
  const times = () => admin("SELECT key, round(extract(epoch FROM expires_at - now())) FROM app.oauth_state");

  test("stored again takes the new value and its full time", async () => {
    const { state } = setup();
    await state.set("again", { verifier: "one" });
    await admin("UPDATE app.oauth_state SET expires_at = now() + interval '1 minute'");
    await state.set("again", { verifier: "two" });
    expect(await times()).toMatch(/^again\|(599|600)$/);
    expect(await state.take("again")).toEqual({ verifier: "two" });
  });

  test("is taken alone, and one nobody started is not there", async () => {
    const { state } = setup();
    await state.set("mine", { verifier: "mine" });
    await state.set("other", { verifier: "other" });
    expect(await state.take("nobody's")).toBeUndefined();
    expect(await state.take("mine")).toEqual({ verifier: "mine" });
    expect(await admin("SELECT key FROM app.oauth_state")).toBe("other");
  });

  test("whose value came from another one does not open, and is over", async () => {
    const { state } = setup();
    await state.set("mine", { verifier: "mine" });
    await state.set("other", { verifier: "other" });
    await admin("UPDATE app.oauth_state SET jwe = (SELECT jwe FROM app.oauth_state WHERE key = 'other')");
    await expect(state.take("mine")).rejects.toMatchObject({ code: "store.unavailable" });
    expect(await admin("SELECT key FROM app.oauth_state")).toBe("other");
  });

  test("that Postgres refuses to store or take fails as unavailable, with its reason, and changes nothing", async () => {
    await setup().state.set("kept", { verifier: "v" });
    const refused = setup(await postgres.connectAs(database, "indexer", 1)).state;
    for (const work of [() => refused.set("kept", { verifier: "w" }), () => refused.take("kept")]) {
      const error = await failureOf(work);
      expect(error).toMatchObject({ code: "store.unavailable" });
      expect(sqlstateOf(error)).toBe("42501");
    }
    expect(await setup().state.get("kept")).toEqual({ verifier: "v" });
  });
});

describe("the grants the hourly cleanup looks through", () => {
  const did = (letter: string) => `did:plc:${letter.repeat(24)}`;
  beforeEach(async () => {
    await postgres.empty(database);
    await admin(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at, tried_at) VALUES
      ('${did("a")}', 's1.k1.x', 'k1', now() - interval '3 hours', now() - interval '2 hours'),
      ('${did("b")}', 's1.k1.x', 'k1', now() - interval '5 hours', NULL),
      ('${did("c")}', 's1.k1.x', 'k1', now() - interval '4 hours', NULL),
      ('${did("d")}', 's1.k1.x', 'k1', now() - interval '10 minutes', NULL)`);
  });
  afterEach(() => postgres.empty(database));
  const tried = () => admin("SELECT did FROM app.oauth_session WHERE tried_at > now() - interval '1 minute'");

  test("are those stored long enough ago, the longest without a try first", async () => {
    expect(await grantsOlderThan(backend, 3600)).toEqual([did("b"), did("c"), did("a")]);
    expect(await grantsOlderThan(backend, 24 * 3600)).toEqual([]);
  });

  test("go behind the others once tried, alone; a try at one that is gone changes nothing", async () => {
    await grantTried(backend, did("b"));
    expect(await tried()).toBe(did("b"));
    expect(await grantsOlderThan(backend, 3600)).toEqual([did("c"), did("a"), did("b")]);
    await grantTried(backend, did("e"));
    expect(await tried()).toBe(did("b"));
    expect(await admin("SELECT count(*) FROM app.oauth_session")).toBe("4");
  });

  test("are not read or marked by a role that may not, and Postgres's reason is kept", async () => {
    const indexer = await postgres.connectAs(database, "indexer", 1);
    for (const work of [
      () => grantsOlderThan(indexer, 0),
      () => grantTried(indexer, did("a")),
      () => oauthSessionExists(indexer, did("a")),
    ])
      expect(sqlstateOf(await failureOf(work))).toBe("42501");
    expect(await tried()).toBe("");
  });
});

describe("a sign-in's grant against its account's deletion", () => {
  const DID = "did:plc:dddddddddddddddddddddddd" as Did;
  const grant = (a: string): Saved => ({ authMethod: { method: "none" }, tokenSet: { a } });
  const held = () =>
    admin(`SELECT (SELECT count(*) FROM app.oauth_session WHERE did = '${DID}'),
                  (SELECT count(*) FROM app.replaced_grant WHERE did = '${DID}')`);
  /** Stores that work inside `tx`: a transaction of their own is this one. */
  const within = (tx: Pool): Pool =>
    new Proxy(tx, {
      get: (target, key) =>
        key === "begin"
          ? (work: (sql: Pool) => Promise<unknown>) => work(target)
          : (Reflect.get(target, key, target) as unknown),
    });
  const deletion = (pool: Pool) =>
    createErasedMembers(pool, { pool, log: silent }, (_did, work) => work(new AbortController().signal)).begin(DID);
  /** Until `work` is over, or waits for the member's lock. */
  async function settledOrWaiting(work: Promise<unknown>) {
    let over = false;
    void work.catch(() => undefined).finally(() => (over = true));
    while (!over && (await admin("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")) === "0")
      await Bun.sleep(5);
  }
  /** The first grant of the account, or one in place of `old`. */
  const CASES = ["the first grant", "a grant in place of another"] as const;

  beforeEach(async () => {
    await postgres.empty(database);
    await signUp(admin, DID);
  });

  describe.each(CASES)("%s", (which) => {
    const before = which === "the first grant" ? "0|0" : "1|0";
    const after = which === "the first grant" ? "1|0" : "1|1";
    async function signIn() {
      const { session } = setup();
      const admission = await signedInAs(admin, DID);
      if (which === "a grant in place of another") await session.setOver(DID, undefined, grant("old"), admission);
      const old = await session.replaceable(DID);
      return (pool: Pool = backend) => setup(pool).session.setOver(DID, old, grant("new"), admission);
    }

    test("is refused once the deletion is on record", async () => {
      const store = await signIn();
      await deletion(backend);
      await expect(store()).rejects.toMatchObject({ code: "store.superseded" });
      expect(await held()).toBe(before);
    });

    test("is refused when the deletion is recorded while it waits", async () => {
      const store = await signIn();
      let stored: Promise<unknown> | undefined;
      await backend.begin(async (tx) => {
        await deletion(within(tx));
        stored = store().then(
          () => "stored",
          (error: { code?: string }) => error.code,
        );
        await settledOrWaiting(stored);
      });
      expect(await stored).toBe("store.superseded");
      expect(await held()).toBe(before);
    });

    test("lands before the deletion is on record, which then finds it", async () => {
      const store = await signIn();
      let deleted: Promise<unknown> | undefined;
      await backend.begin(async (tx) => {
        await store(within(tx));
        deleted = deletion(backend);
        await settledOrWaiting(deleted);
        expect(await admin(`SELECT count(*) FROM app.erasure_pending`)).toBe("0");
      });
      await deleted;
      expect(await held()).toBe(after);
    });

    test("is refused once the account is gone", async () => {
      const store = await signIn();
      await admin(`DELETE FROM auth."user"; INSERT INTO app.erased_member (did) VALUES ('${DID}')`);
      await expect(store()).rejects.toMatchObject({ code: "store.superseded" });
    });

    test("is stored for someone who is back and has not agreed to the terms yet", async () => {
      const store = await signIn();
      await admin(`INSERT INTO app.erased_member (did) VALUES ('${DID}')`);
      await store();
      expect(await held()).toBe(after);
    });

    test("is stored for a sign-up that was queued as abandoned", async () => {
      const store = await signIn();
      await admin(`INSERT INTO app.erasure_pending (did, next_at, kind) VALUES ('${DID}', now(), 'abandoned')`);
      await store();
      expect(await held()).toBe(after);
    });
  });
});
