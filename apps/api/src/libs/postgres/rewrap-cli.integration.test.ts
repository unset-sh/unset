// `seal:rewrap` against real Postgres as `backend`: values sealed under one key move to the newly active key and open
// with it alone, a value under a key the keyring lacks is counted and left, and the door's columns are not touched.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createJweSealer, type Keyring, parseKeyring, jweUnder, type RewrapStore, resealColumn } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import type { LogEvent, LogFields, Logger } from "../../shared/log/index.ts";
import { createOAuthSessionStore, createOAuthStateStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { createReplacedGrantStore } from "./replaced-grants.ts";
import { columnStore, rewrapSealedColumns } from "./rewrap-cli.ts";
import { sealedContext } from "./sealed-columns.ts";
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
beforeEach(() => postgres.empty(database));
afterAll(() => postgres.stop());

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");
const keyring = (active: string, keys: Record<string, string>) =>
  parseKeyring(JSON.stringify({ active, keys })) as Keyring;
/** The name a key goes by in what is stored, whatever its keyring calls it. */
const nameOf = (fill: number) => keyring("k", { k: key(fill) }).namedByKey().active;
const [A, B, C] = [nameOf(1), nameOf(2), nameOf(3)];
const contextOf = (row: string) => sealedContext("app.oauth_state.jwe", row);
const onlyA = keyring("a", { a: key(1) });
const aThenB = keyring("b", { a: key(1), b: key(2) });
const onlyB = keyring("b", { b: key(2) });
const onlyC = keyring("c", { c: key(3) });

function recorder() {
  const lines: { event: LogEvent; fields: LogFields }[] = [];
  const record = (event: LogEvent, fields: LogFields = {}) => {
    lines.push({ event, fields });
  };
  const log: Logger = { info: record, warn: record, error: record, logError: () => undefined };
  return { lines, log };
}

const silent = recorder().log;
const store = (ring: Keyring) =>
  createOAuthStateStore<{ n: number }>({ pool: backend, sealer: createJweSealer(ring.namedByKey()), log: silent });
const admin = (text: string) => postgres.sql(database, text);

describe("seal:rewrap", () => {
  test("moves every value to the active key, which alone then opens them", async () => {
    const keys = Array.from({ length: 7 }, (_, n) => `state-${n}`);
    for (const [n, k] of keys.entries()) await store(onlyA).set(k, { n });
    const { lines, log } = recorder();

    const left = await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });

    expect(left).toBe(0);
    expect(await admin(`SELECT count(*) FROM app.oauth_state WHERE NOT starts_with(jwe, '${jweUnder(B)}')`)).toBe("0");
    for (const [n, k] of keys.entries()) expect(await store(onlyB).get(k)).toEqual({ n });
    expect(lines).toContainEqual({
      event: "seal.rewrap_moved",
      fields: { column: "app.oauth_state.jwe", kid: A, count: 7 },
    });
    expect(lines.at(-1)).toEqual({ event: "seal.rewrap_done", fields: { kid: B, count: 0 } });
    expect(JSON.stringify(lines)).not.toContain("state-");
  });

  test("a replaced grant, sealed to its member as well as its row, moves with them and opens for that member", async () => {
    type Saved = { authMethod: { method: "none" }; n: number };
    const DID = `did:plc:${"r".repeat(24)}` as Did;
    const using = (ring: Keyring) => ({ pool: backend, sealer: createJweSealer(ring.namedByKey()), log: silent });
    await signUp(admin, DID);
    const admission = await signedInAs(admin, DID);
    const sessions = createOAuthSessionStore<Saved>(using(onlyA));
    await sessions.setOver(DID, undefined, { authMethod: { method: "none" }, n: 1 }, admission);
    await sessions.setOver(DID, await sessions.replaceable(DID), { authMethod: { method: "none" }, n: 2 }, admission);

    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log: silent })).toBe(0);

    const [old] = await createReplacedGrantStore<Saved>(using(onlyB)).of(DID);
    expect(await old?.open()).toEqual({ authMethod: { method: "none" }, n: 1 });
  });

  test("a grant set aside unopened, still sealed to the row it came from, moves and opens for its member", async () => {
    type Saved = { authMethod: { method: "none" }; n: number };
    const DID = `did:plc:${"s".repeat(24)}` as Did;
    const using = (ring: Keyring) => ({ pool: backend, sealer: createJweSealer(ring.namedByKey()), log: silent });
    await signUp(admin, DID);
    const admission = await signedInAs(admin, DID);
    await createOAuthSessionStore<Saved>(using(onlyA)).setOver(
      DID,
      undefined,
      { authMethod: { method: "none" }, n: 1 },
      admission,
    );
    const without = createOAuthSessionStore<Saved>(using(onlyB));
    const old = await without.replaceable(DID);
    if (old === undefined) throw new Error("no grant");
    await without.retire(DID, old);

    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log: silent })).toBe(0);

    const [aside] = await createReplacedGrantStore<Saved>(using(onlyB)).of(DID);
    expect(await aside?.open()).toEqual({ authMethod: { method: "none" }, n: 1 });
  });

  test("the account of a match nobody has the report of yet moves too", async () => {
    const id = crypto.randomUUID();
    const context = sealedContext("evidence.package.unreported", id);
    const under = (ring: Keyring) => createJweSealer(ring.namedByKey());
    const owed = await under(onlyA).seal(new TextEncoder().encode("whose"), context);
    await admin(`INSERT INTO evidence.package (id, sealed, manifest, unreported)
      VALUES ('${id}', 'b1.${"A".repeat(43)}.${"A".repeat(16)}.AAAA', '{}', '${owed}')`);

    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log: silent })).toBe(0);

    const moved = await admin("SELECT unreported FROM evidence.package");
    expect(new TextDecoder().decode(await under(onlyB).unseal(moved, context))).toBe("whose");
  });

  test("a second run finds nothing to move", async () => {
    await store(onlyA).set("state-again", { n: 1 });
    const first = recorder();
    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log: first.log })).toBe(0);
    expect(first.lines.filter(({ event }) => event === "seal.rewrap_moved")).toEqual([
      { event: "seal.rewrap_moved", fields: { column: "app.oauth_state.jwe", kid: A, count: 1 } },
    ]);
    const { lines, log } = recorder();
    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log })).toBe(0);
    expect(lines.filter(({ event }) => event === "seal.rewrap_moved")).toEqual([]);
  });

  test("works through more rows than one batch", async () => {
    for (let n = 0; n < 5; n += 1) await store(onlyA).set(`batch-${n}`, { n });
    const states = columnStore(backend, "app.oauth_state.jwe", { rowKey: "key" });
    const counts = await resealColumn(states, createJweSealer(aThenB.namedByKey()), contextOf, B, 2);
    expect(counts.rewrapped.get(A)).toBe(5);
    expect(counts.left).toBe(0);
  });

  test("a value under a key the keyring lacks is counted as failed and left, so the run exits non-zero", async () => {
    await store(onlyC).set("orphan", { n: 1 });
    const { lines, log } = recorder();

    const left = await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });

    expect(left).toBe(1);
    expect(lines).toContainEqual({
      event: "seal.rewrap_failed",
      fields: { column: "app.oauth_state.jwe", kid: C, count: 1 },
    });
    expect(
      await admin(`SELECT count(*) FROM app.oauth_state WHERE key = 'orphan' AND starts_with(jwe, '${jweUnder(C)}')`),
    ).toBe("1");
  });

  test("a damaged value is counted as failed and left unchanged, so the run exits non-zero", async () => {
    await admin(`DELETE FROM app.oauth_state`);
    await store(onlyA).set("damaged", { n: 1 });
    await store(onlyA).set("intact", { n: 2 });
    const before = await admin(`SELECT jwe FROM app.oauth_state WHERE key = 'damaged'`);
    const parts = before.split(".");
    parts[2] = Buffer.alloc(12, 7).toString("base64url"); // the IV
    const damaged = parts.join(".");
    await admin(`UPDATE app.oauth_state SET jwe = '${damaged}' WHERE key = 'damaged'`);
    const { lines, log } = recorder();

    const left = await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });

    expect(left).toBe(1);
    expect(lines).toContainEqual({
      event: "seal.rewrap_failed",
      fields: { column: "app.oauth_state.jwe", kid: A, count: 1 },
    });
    expect(await admin(`SELECT jwe FROM app.oauth_state WHERE key = 'damaged'`)).toBe(damaged);
    expect(await store(onlyB).get("intact")).toEqual({ n: 2 });
  });

  test("a row replaced between the read and the write is not overwritten and is counted as raced", async () => {
    await admin(`DELETE FROM app.oauth_state`);
    await store(onlyA).set("contested", { n: 1 });
    await store(onlyB).set("replacement", { n: 2 });
    const replacement = await admin(`SELECT jwe FROM app.oauth_state WHERE key = 'replacement'`);
    await admin(`DELETE FROM app.oauth_state WHERE key = 'replacement'`);
    const real = columnStore(backend, "app.oauth_state.jwe", { rowKey: "key" });
    const racing: RewrapStore = {
      ...real,
      swap: async (row, next) => {
        await admin(`UPDATE app.oauth_state SET jwe = '${replacement}' WHERE key = 'contested'`);
        return real.swap(row, next);
      },
    };

    const counts = await resealColumn(racing, createJweSealer(aThenB.namedByKey()), contextOf, B);

    expect(counts.raced).toBe(1);
    expect(counts.rewrapped.size).toBe(0);
    expect(counts.left).toBe(0);
    expect(await admin(`SELECT jwe FROM app.oauth_state WHERE key = 'contested'`)).toBe(replacement);
  });

  test("the key's name in the keyring file is not what a value is found by, so a new name moves nothing", async () => {
    await store(onlyA).set("renamed", { n: 1 });
    const { lines, log } = recorder();
    expect(await rewrapSealedColumns({ pool: backend, keyring: keyring("z", { z: key(1) }), log })).toBe(0);
    expect(lines.filter(({ event }) => event === "seal.rewrap_moved")).toEqual([]);
  });

  test("skips the door's columns, a column with a form and one no longer read", async () => {
    const { lines, log } = recorder();
    await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });
    const named = lines.map(({ fields }) => fields.column).filter(Boolean);
    expect(named.some((column) => String(column).startsWith("door."))).toBe(false);
    expect(lines).toContainEqual({
      event: "seal.rewrap_skipped",
      fields: { column: "evidence.package.sealed", kind: "sealTo" },
    });
    expect(lines).toContainEqual({
      event: "seal.rewrap_skipped",
      fields: { column: "app.oauth_session.sealed", kind: "retired" },
    });
  });
});
