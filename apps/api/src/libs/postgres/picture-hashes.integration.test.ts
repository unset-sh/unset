// The hashes of pictures as `backend` keeps them on a real Postgres. Fails, never skips, without PGHOST and PGUSER.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createPictureHashes } from "./picture-hashes.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const PDQS = [
  { hash: "0f".repeat(32), quality: 100 },
  { hash: "f0".repeat(32), quality: 0 },
];
const [SEEN, OLD, NEW] = ["11", "22", "33"].map((byte) => byte.repeat(32)) as [string, string, string];

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => void (await postgres.sql(database, "TRUNCATE app.picture_hash")));

const lastSeen = (file: string, days: number) =>
  postgres.sql(database, `UPDATE app.picture_hash SET seen_on = CURRENT_DATE - ${days} WHERE file = '\\x${file}'`);

test("come back as they were kept, once for each file", async () => {
  const hashes = createPictureHashes(pool);
  expect(await hashes.get(NEW)).toBeUndefined();
  await Promise.all([hashes.keep(NEW, PDQS), hashes.keep(NEW, PDQS)]);
  expect(await hashes.get(NEW)).toEqual(PDQS);
  expect(await postgres.sql(database, "SELECT count(*) FROM app.picture_hash")).toBe("1");
});

/** Written beside the store, as a fault or a restored backup would. */
const write = (file: string, pdqs: unknown) =>
  postgres.sql(
    database,
    `INSERT INTO app.picture_hash (file, pdqs) VALUES ('\\x${file}', '${JSON.stringify(pdqs)}')
     ON CONFLICT (file) DO UPDATE SET pdqs = excluded.pdqs`,
  );
const [HASH] = PDQS;

test.each<[string, unknown[]]>([
  ["no hash", [{ quality: 90 }]],
  ["a hash of another length", [HASH, { hash: "0f", quality: 90 }]],
  ["a hash that is not hex", [{ hash: "z".repeat(64), quality: 90 }]],
  ["a quality that is no whole number", [{ hash: HASH?.hash, quality: 0.5 }]],
  ["a quality over 100", [{ hash: HASH?.hash, quality: 101 }]],
  ["a quality in words", [{ hash: HASH?.hash, quality: "90" }]],
  ["something else", [null]],
])("%s counts as not there, and the picture's next hashes take its place", async (_what, pdqs) => {
  const hashes = createPictureHashes(pool);
  await write(NEW, pdqs);
  expect(await hashes.get(NEW)).toBeUndefined();
  await hashes.keep(NEW, PDQS);
  expect(await hashes.get(NEW)).toEqual(PDQS);
});

test.each<[string, unknown[]]>([
  ["none", []],
  ["more than three", [HASH, HASH, HASH, HASH]],
])("the table takes no picture with %s", async (_what, pdqs) => {
  expect(
    await write(NEW, pdqs).then(
      () => "taken",
      (error: unknown) => String(error),
    ),
  ).toContain("picture_hash_pdqs");
});

test("go a year after their picture was last looked at or uploaded again, and no sooner", async () => {
  const hashes = createPictureHashes(pool);
  for (const file of [SEEN, OLD]) await hashes.keep(file, PDQS);
  await hashes.keep(NEW, PDQS);
  for (const file of [SEEN, NEW, OLD]) await lastSeen(file, 366);
  expect(await hashes.get(SEEN)).toEqual(PDQS);
  await hashes.keep(NEW, PDQS);
  expect(await hashes.sweep()).toBe(1);
  expect([await hashes.get(SEEN), await hashes.get(OLD), await hashes.get(NEW)]).toEqual([PDQS, undefined, PDQS]);
  await lastSeen(SEEN, 365);
  expect(await hashes.sweep()).toBe(0);
});
