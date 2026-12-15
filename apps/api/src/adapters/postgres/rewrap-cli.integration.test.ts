// `seal:rewrap` against real Postgres as `backend`: values sealed under one key move to the newly active key and open
// with it alone, a value under a key the keyring lacks is counted and left, and the door's columns are not touched.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createSealer, type Keyring, parseKeyring, type RewrapStore, rewrapColumn } from "@unset-sh/seal";
import type { LogEvent, LogFields, Logger } from "../../shared/log/index.ts";
import { createOAuthStateStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { columnStore, rewrapSealedColumns } from "./rewrap-cli.ts";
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
  createOAuthStateStore<{ n: number }>({ pool: backend, sealer: createSealer(ring), log: silent });
const admin = (text: string) => postgres.sql(database, text);

describe("seal:rewrap", () => {
  test("moves every value to the active key, which alone then opens them", async () => {
    const keys = Array.from({ length: 7 }, (_, n) => `state-${n}`);
    for (const [n, k] of keys.entries()) await store(onlyA).set(k, { n });
    const { lines, log } = recorder();

    const left = await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });

    expect(left).toBe(0);
    expect(await admin(`SELECT count(*) FROM app.oauth_state WHERE sealed::text NOT LIKE 's1.b.%'`)).toBe("0");
    for (const [n, k] of keys.entries()) expect(await store(onlyB).get(k)).toEqual({ n });
    expect(lines).toContainEqual({
      event: "seal.rewrap_moved",
      fields: { column: "app.oauth_state.sealed", kid: "a", count: 7 },
    });
    expect(lines.at(-1)).toEqual({ event: "seal.rewrap_done", fields: { kid: "b", count: 0 } });
    expect(JSON.stringify(lines)).not.toContain("state-");
  });

  test("a second run finds nothing to move", async () => {
    await store(onlyA).set("state-again", { n: 1 });
    const first = recorder();
    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log: first.log })).toBe(0);
    expect(first.lines.filter(({ event }) => event === "seal.rewrap_moved")).toEqual([
      { event: "seal.rewrap_moved", fields: { column: "app.oauth_state.sealed", kid: "a", count: 1 } },
    ]);
    const { lines, log } = recorder();
    expect(await rewrapSealedColumns({ pool: backend, keyring: aThenB, log })).toBe(0);
    expect(lines.filter(({ event }) => event === "seal.rewrap_moved")).toEqual([]);
  });

  test("works through more rows than one batch", async () => {
    for (let n = 0; n < 5; n += 1) await store(onlyA).set(`batch-${n}`, { n });
    const states = columnStore(backend, "app.oauth_state.sealed", "key");
    const counts = await rewrapColumn(states, createSealer(aThenB), "b", 2);
    expect(counts.rewrapped.get("a")).toBe(5);
    expect(counts.left).toBe(0);
  });

  test("a value under a key the keyring lacks is counted as failed and left, so the run exits non-zero", async () => {
    await store(onlyC).set("orphan", { n: 1 });
    const { lines, log } = recorder();

    const left = await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });

    expect(left).toBe(1);
    expect(lines).toContainEqual({
      event: "seal.rewrap_failed",
      fields: { column: "app.oauth_state.sealed", kid: "c", count: 1 },
    });
    expect(
      await admin(`SELECT count(*) FROM app.oauth_state WHERE key = 'orphan' AND sealed::text LIKE 's1.c.%'`),
    ).toBe("1");
  });

  test("a value whose wrapped key is damaged is counted as failed and left unchanged, so the run exits non-zero", async () => {
    await admin(`DELETE FROM app.oauth_state`);
    await store(onlyA).set("damaged", { n: 1 });
    await store(onlyA).set("intact", { n: 2 });
    const before = await admin(`SELECT sealed::text FROM app.oauth_state WHERE key = 'damaged'`);
    const parts = before.split(".");
    parts[2] = Buffer.alloc(12, 7).toString("base64url");
    const damaged = parts.join(".");
    await admin(`UPDATE app.oauth_state SET sealed = '${damaged}' WHERE key = 'damaged'`);
    const { lines, log } = recorder();

    const left = await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });

    expect(left).toBe(1);
    expect(lines).toContainEqual({
      event: "seal.rewrap_failed",
      fields: { column: "app.oauth_state.sealed", kid: "a", count: 1 },
    });
    expect(await admin(`SELECT sealed::text FROM app.oauth_state WHERE key = 'damaged'`)).toBe(damaged);
    expect(await store(onlyB).get("intact")).toEqual({ n: 2 });
  });

  test("a row replaced between the read and the write is not overwritten and is counted as raced", async () => {
    await admin(`DELETE FROM app.oauth_state`);
    await store(onlyA).set("contested", { n: 1 });
    await store(onlyB).set("replacement", { n: 2 });
    const replacement = await admin(`SELECT sealed::text FROM app.oauth_state WHERE key = 'replacement'`);
    await admin(`DELETE FROM app.oauth_state WHERE key = 'replacement'`);
    const real = columnStore(backend, "app.oauth_state.sealed", "key");
    const racing: RewrapStore = {
      ...real,
      swap: async (row, next) => {
        await admin(`UPDATE app.oauth_state SET sealed = '${replacement}' WHERE key = 'contested'`);
        return real.swap(row, next);
      },
    };

    const counts = await rewrapColumn(racing, createSealer(aThenB), "b");

    expect(counts.raced).toBe(1);
    expect(counts.rewrapped.size).toBe(0);
    expect(counts.left).toBe(0);
    expect(await admin(`SELECT sealed::text FROM app.oauth_state WHERE key = 'contested'`)).toBe(replacement);
  });

  test("skips the door's columns and a column with a form", async () => {
    const { lines, log } = recorder();
    await rewrapSealedColumns({ pool: backend, keyring: aThenB, log });
    const named = lines.map(({ fields }) => fields.column).filter(Boolean);
    expect(named.some((column) => String(column).startsWith("door."))).toBe(false);
    expect(lines).toContainEqual({
      event: "seal.rewrap_skipped",
      fields: { column: "evidence.package.sealed", kind: "sealTo" },
    });
  });
});
