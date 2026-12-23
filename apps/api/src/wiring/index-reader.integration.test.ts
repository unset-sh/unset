// Who reads Tap's channel when several processes could: one at a time, over the real lock in Postgres, with the next
// one taking over. Tap stands in. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { LockNamespace } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { type FakeTap, fakeTap } from "../libs/tap/tap.fake.ts";
import type { Logger } from "../shared/log/index.ts";
import { createIndexReader, type IndexReaderOptions } from "./index-reader.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const REV = "3n3pfgfshrz2d";
const KEYS = ["3n3nteahpxc2a", "3n3nteahpxc2b"] as const;
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let tap: FakeTap;
const ends: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "indexer", 2);
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(async () => {
  await postgres.sql(database, "DELETE FROM appview.record");
  tap = fakeTap();
});
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  await tap.stop();
});

const until = async (done: () => boolean | Promise<boolean>) => {
  const deadline = performance.now() + 10_000;
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error("it did not happen within 10 s");
    await Bun.sleep(10);
  }
};
const stored = () => postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record");

/** A process that could read, with a lock connection of its own. */
async function start(options: Partial<IndexReaderOptions> = {}) {
  const reader = createIndexReader({
    log: silent,
    pool,
    lockPool: await postgres.connectAs(database, "indexer", 1),
    url: tap.url,
    password: "",
    waitMs: 200,
    ...options,
  });
  const stopping = new AbortController();
  const running = reader.run(stopping.signal);
  const stop = () => {
    stopping.abort();
    return running;
  };
  ends.push(stop);
  return { reader, stop };
}
const cutLocks = () =>
  postgres.sql(
    database,
    `SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 2
      AND classid = ${LockNamespace.indexReader}
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
  );

test("one process reads; when it stops, the next takes over and misses nothing", async () => {
  const beats: string[] = [];
  const first = await start();
  await until(() => first.reader.reading() && tap.open() === 1);
  const silence: number[] = [];
  const second = await start({
    beat: () => void beats.push("second"),
    log: { ...silent, info: (event) => void (event === "index.reader_on" && silence.push(second.reader.silentS())) },
  });
  tap.write(DID, KEYS[0], REV, CARD, CID);
  await until(() => tap.waiting() === 0 && beats.length > 1);
  // The second has waited for over a second, which is not Tap's silence once it reads.
  await Bun.sleep(1_100);
  expect([first.reader.reading(), second.reader.reading(), tap.connections()]).toEqual([true, false, 1]);
  await first.stop();
  tap.write(DID, KEYS[1], REV, CARD, CID);
  await until(() => tap.waiting() === 0);
  expect([first.reader.reading(), second.reader.reading(), tap.connections()]).toEqual([false, true, 2]);
  expect(silence).toEqual([0]);
  expect(await stored()).toBe(KEYS.join(","));
});

test("a process whose lock is lost stores nothing more, and what it had in hand comes to the next reader", async () => {
  const log: string[] = [];
  const first = await start({ log: { ...silent, info: (event) => void log.push(event) } });
  await until(() => tap.open() === 1);
  // The index is locked, so the write in hand waits while the lock goes.
  const owner = await postgres.connectAs(database, "indexer", 1);
  const [locked, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const holding = owner.begin(async (tx) => {
    await tx`INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES (${DID}, 'sh.unset.card', ${KEYS[0]}, ${CID}, ${REV}, '{}'::jsonb)`;
    locked.resolve();
    await release.promise;
    throw new Error("undone");
  });
  await locked.promise;
  tap.write(DID, KEYS[0], REV, CARD, CID);
  tap.write(DID, KEYS[1], REV, CARD, CID);
  await Bun.sleep(100);
  await cutLocks();
  await until(() => first.reader.reading());
  release.resolve();
  await holding.catch(() => undefined);
  await until(() => tap.waiting() === 0);
  expect(await stored()).toBe(KEYS.join(","));
  expect(log.filter((event) => event.startsWith("index.reader"))).toEqual([
    "index.reader_on",
    "index.reader_off",
    "index.reader_on",
  ]);
  expect(tap.open()).toBe(1);
});

test("a stop while another process reads does not wait for its turn", async () => {
  const first = await start();
  await until(() => first.reader.reading());
  const second = await start({ waitMs: 60_000 });
  await Bun.sleep(50);
  const from = performance.now();
  await second.stop();
  expect(performance.now() - from).toBeLessThan(1_000);
  expect(first.reader.reading()).toBe(true);
});

test("everyone is to be compared when it begins to read, not after a short drop; one account once its repo was read again", async () => {
  const asked: string[] = [];
  await start({
    onReturn: () => void asked.push("everyone"),
    onReread: (did) => void asked.push(did),
    rereadQuietMs: 200,
  });
  await until(() => tap.open() === 1);
  tap.write(DID, KEYS[0], REV, CARD, CID);
  await until(() => tap.waiting() === 0);
  tap.drop();
  await until(() => tap.connections() === 2);
  tap.write(DID, KEYS[0], REV, CARD, CID, false);
  tap.write(DID, KEYS[1], REV, CARD, CID, false);
  await until(() => asked.length === 2);
  await Bun.sleep(300);
  expect(asked).toEqual(["everyone", DID]);
});
