// What plugins left of members erased lately goes again within the hour, by the API's own job over real Postgres and
// Valkey; the stored values are in memory. Fails, never skips, without PGHOST, PGUSER, VALKEY_URL and VALKEY_PASSWORD.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { createErasedMembers, recordErased } from "../libs/postgres/erased-members.ts";
import { createDb, type Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";
import { createLogger } from "../shared/log/index.ts";
import { wirePluginLeftovers } from "./plugin-leftovers.ts";
import { until } from "./test-process.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-leftovers.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);
const [GONE, LONG_GONE, MEMBER, BACK, STUCK] = ["a", "b", "c", "d", "e"].map(
  (letter) => `did:plc:${letter.repeat(24)}`,
) as [Did, Did, Did, Did, Did];

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
beforeEach(() => postgres.empty(database));
afterAll(async () => {
  valkey.close();
  await postgres?.stop();
});

test("the hourly pass clears what is left of erased members, however long ago, and of nobody else", async () => {
  await postgres.sql(
    database,
    `INSERT INTO app.erased_member (did, erased_at) VALUES
       ('${STUCK}', now() - interval '47 hours'), ('${BACK}', now() - interval '30 hours'),
       ('${GONE}', now() - interval '1 hour'),
       ('${LONG_GONE}', now() - interval '90 days')`,
  );
  const left = new Set<Did>([GONE, LONG_GONE, MEMBER, BACK, STUCK]);
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
  const erased = createErasedMembers(pool, { pool, log }, (_did, work) => work(new AbortController().signal));
  let backInTime = false;
  const storedValues = {
    forget: async (did: Did) => {
      if (did === STUCK) {
        // While the pass is at another member, this one signs up again and agrees to the terms.
        if (!backInTime) await postgres.sql(database, `SELECT app.come_back('${BACK}')`);
        backInTime = true;
        throw new Error("the store is down for this one");
      }
      left.delete(did);
    },
  };
  const prefix = `plugin-leftovers-test-${crypto.randomUUID()}`;
  const jobs = createJobs({ valkey: VALKEY, log, prefix });
  try {
    wirePluginLeftovers({ log, erased, storedValues }, jobs);
    await until(() => !left.has(GONE), 20_000);
    expect([...left]).toEqual([MEMBER, BACK, STUCK]);
  } finally {
    await jobs.stop();
    await wipeQueue(valkey, prefix);
  }
}, 60_000);

test("a member is due until a cleaning succeeded a day after they were erased, and again once erased anew", async () => {
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
  const erased = createErasedMembers(pool, { pool, log }, (_did, work) => work(new AbortController().signal));
  const seen: Did[] = [];
  let down = false;
  const pass = async () => {
    seen.length = 0;
    const store = (did: Did) => {
      seen.push(did);
      return down ? Promise.reject(new Error("the store is down")) : Promise.resolve();
    };
    await erased.again(store, new AbortController().signal).catch(() => undefined);
    return [...seen];
  };
  const aged = (hours: number) =>
    postgres.sql(database, `UPDATE app.erased_member SET erased_at = now() - interval '${hours} hours'`);
  await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${GONE}')`);
  expect([await pass(), await pass()]).toEqual([[GONE], [GONE]]);
  down = true;
  await aged(24 * 7 - 1);
  expect([await pass(), await erased.overdue()]).toEqual([[GONE], 0]);
  await aged(24 * 90);
  expect([await pass(), await pass()]).toEqual([[GONE], [GONE]]);
  expect(await erased.overdue()).toBe(1);
  down = false;
  expect([await pass(), await pass()]).toEqual([[GONE], []]);
  expect(await erased.overdue()).toBe(0);
  await createDb(pool).transaction((tx) => recordErased(tx, GONE));
  expect(await pass()).toEqual([GONE]);
});

test("the pass reaches every erased member, however many went at one moment", async () => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const many = Array.from({ length: 1_100 }, (_, n) => {
    const own = [n / 676, n / 26, n].map((at) => letters[Math.floor(at) % 26]).join("");
    return `did:plc:${own.padEnd(24, "2")}` as Did;
  });
  await postgres.sql(
    database,
    `INSERT INTO app.erased_member (did, erased_at)
       SELECT did, now() - interval '1 day' FROM unnest(ARRAY['${many.join("','")}']) AS did`,
  );
  // The pass itself says when it is over: how long it takes for this many depends on the machine.
  const over = Promise.withResolvers<void>();
  const write = (line: string) => line.includes("plugin.leftovers_done") && over.resolve();
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write });
  const erased = createErasedMembers(pool, { pool, log }, (_did, work) => work(new AbortController().signal));
  const cleared: Did[] = [];
  const prefix = `plugin-leftovers-test-${crypto.randomUUID()}`;
  const jobs = createJobs({ valkey: VALKEY, log, prefix });
  try {
    wirePluginLeftovers({ log, erased, storedValues: { forget: async (did) => void cleared.push(did) } }, jobs);
    await over.promise;
    expect(cleared.toSorted()).toEqual(many.toSorted());
  } finally {
    await jobs.stop();
    await wipeQueue(valkey, prefix);
  }
}, 240_000);
