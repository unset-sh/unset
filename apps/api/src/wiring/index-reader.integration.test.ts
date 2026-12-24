// Who reads Tap's channel when several processes could: one at a time, over the real lock in Postgres, with the next
// one taking over. Tap stands in. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { newRecordKey } from "../libs/atproto/pds/space-repo.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { endHolders } from "../libs/postgres/test-locks.ts";
import { type FakeTap, fakeTap } from "../libs/tap/tap.fake.ts";
import type { Did } from "../shared/identity/index.ts";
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
  await postgres.sql(
    database,
    `DELETE FROM appview.record; DELETE FROM appview.left_repo; DELETE FROM appview.comparison_due;
      DELETE FROM appview.page_change; DELETE FROM app.erased_member; DELETE FROM appview.deletion`,
  );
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
/** Who is due to be compared with their PDS by now, or with `ever` at any time. */
const due = (ever = false) =>
  postgres.sql(
    database,
    `SELECT coalesce(string_agg(did, ','), '') FROM appview.comparison_due WHERE ${ever} OR due_at <= now()`,
  );
const stored = () => postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record");

/** A process that could read, with a lock connection of its own. */
async function start(options: Partial<IndexReaderOptions> = {}) {
  const lockPool = await postgres.connectAs(database, "indexer", 1);
  const reader = createIndexReader({
    log: silent,
    guard: createNetGuard({ internalHosts: [], allowLoopback: false, commit: "a".repeat(40) }),
    pool,
    lockPool,
    url: tap.url,
    password: "",
    waitMs: 200,
    returnWatchedMs: 100,
    ...options,
  });
  const stopping = new AbortController();
  const running = reader.run(stopping.signal);
  const stop = () => {
    stopping.abort();
    return running;
  };
  // The role has ten connections.
  ends.push(() => stop().then(() => lockPool.close()));
  return { reader, stop };
}
const cutLocks = () => postgres.sql(database, endHolders(LockNamespace.indexReader, "tap"));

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
  await owner.close();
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

test("everyone is to be compared each time the channel opens, however short it was away", async () => {
  let asked = 0;
  await start({ onReturn: () => void (asked += 1) });
  await until(() => tap.open() === 1);
  expect(asked).toBe(1);
  for (const connection of [2, 3]) {
    tap.drop();
    await until(() => tap.connections() === connection && asked === connection);
  }
});

test("an account is to be compared once its repo was read again", async () => {
  await start({ quietMs: 1_000 });
  await until(() => tap.open() === 1);
  tap.write(DID, KEYS[0], REV, CARD, CID);
  await until(() => tap.waiting() === 0);
  tap.drop();
  await until(() => tap.connections() === 2);
  expect(await due(true)).toBe("");
  const dueAt = () => postgres.sql(database, "SELECT extract(epoch FROM due_at) FROM appview.comparison_due");
  tap.write(DID, KEYS[0], REV, CARD, CID, false);
  await until(() => tap.waiting() === 0);
  const first = Number(await dueAt());
  tap.write(DID, KEYS[1], REV, CARD, CID, false);
  await until(() => tap.waiting() === 0);
  // However much of the repo is still coming in, the time stays.
  expect(Number(await dueAt())).toBe(first);
  await until(async () => (await due()) === DID);
});

/** Keeps the one connection of `of`, or the card `rkey`, busy until `release`. */
async function hold(of: Pool, rkey?: string) {
  const [busy, free] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const holding = of
    .begin(async (tx) => {
      if (rkey === undefined) await tx`SELECT 1`;
      else
        await tx`INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES (${DID}, 'sh.unset.card', ${rkey}, ${CID}, ${REV}, '{}'::jsonb)`;
      busy.resolve();
      await free.promise;
      throw new Error("undone");
    })
    // It is undone on purpose. ast-grep-ignore: no-silent-catch
    .catch(() => undefined);
  await busy.promise;
  return () => (free.resolve(), holding);
}

test("a write that has not begun when the lock is lost is refused once another process reads", async () => {
  const own = await postgres.connectAs(database, "indexer", 1);
  const lines: [string, unknown][] = [];
  const first = await start({ pool: own, log: { ...silent, warn: (...line) => void lines.push(line as never) } });
  await until(() => first.reader.reading() && tap.open() === 1);
  const second = await start({ waitMs: 60_000 });
  const release = await hold(own);
  tap.write(DID, KEYS[0], REV, CARD, CID);
  await Bun.sleep(100);
  await cutLocks();
  await until(() => second.reader.reading() && tap.open() === 2);
  await until(async () => tap.waiting() === 0);
  // What the second stored was deleted since, as a later event would have it.
  await postgres.sql(database, "DELETE FROM appview.record");
  await release();
  await until(() => lines.some(([event]) => event === "index.store_failed"));
  await Bun.sleep(100);
  expect(await stored()).not.toBe(KEYS[0]);
  await first.stop();
  await own.close();
});

test("a process that begins its turn only after it lost the lock takes nothing from the one that reads now", async () => {
  const own = await postgres.connectAs(database, "indexer", 1);
  const lines: [string, unknown][] = [];
  const release = await hold(own);
  const late = await start({ pool: own, log: { ...silent, warn: (...line) => void lines.push(line as never) } });
  // It has the lock, and its turn waits for the one connection.
  await until(() => late.reader.reading());
  await Bun.sleep(100);
  await cutLocks();
  const now = await start({ waitMs: 60_000 });
  await until(() => now.reader.reading() && tap.open() === 1);
  tap.write(DID, KEYS[0], REV, CARD, CID);
  await until(() => tap.waiting() === 0);
  await release();
  await until(() => lines.some(([event]) => event === "index.reader_failed"));
  tap.write(DID, KEYS[1], REV, CARD, CID);
  await until(() => tap.waiting() === 0);
  expect([now.reader.reading(), now.reader.failing(), tap.connections()]).toEqual([true, 0, 1]);
  expect(await stored()).toBe(KEYS.join(","));
  await late.stop();
  await own.close();
});

test("another process begins to read only once the write in hand of the one before has landed", async () => {
  const first = await start();
  await until(() => first.reader.reading() && tap.open() === 1);
  const second = await start({ waitMs: 60_000 });
  const owner = await postgres.connectAs(database, "indexer", 1);
  const release = await hold(owner, KEYS[0]);
  tap.write(DID, KEYS[0], REV, CARD, CID);
  const waiting =
    "SELECT count(*) FROM pg_locks JOIN pg_stat_activity USING (pid) WHERE NOT granted AND datname = current_database()";
  await until(async () => (await postgres.sql(database, waiting)) !== "0");
  await cutLocks();
  await until(() => second.reader.reading());
  await Bun.sleep(300);
  expect(tap.connections()).toBe(1);
  await release();
  await until(() => tap.connections() > 1 && tap.waiting() === 0);
  expect(await stored()).toBe(KEYS[0]);
  await owner.close();
});

test("an event that cannot be stored is counted until it is, holds nobody else up, and has its account compared", async () => {
  const { reader } = await start({ quietMs: 100 });
  await until(() => tap.open() === 1);
  await postgres.sql(database, `ALTER TABLE appview.record ADD CONSTRAINT mistake CHECK (rkey <> '${KEYS[0]}')`);
  try {
    tap.write(DID, KEYS[0], REV, CARD, CID);
    tap.write("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", KEYS[1], REV, CARD, CID);
    await until(async () => (await stored()) === KEYS[1]);
    await until(async () => (await due()) !== "");
    expect([reader.failing(), tap.waiting(), await due(true)]).toEqual([1, 1, DID]);
  } finally {
    await postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT mistake");
  }
  tap.drop();
  await until(() => tap.waiting() === 0);
  expect(reader.failing()).toBe(0);
  expect(await stored()).toBe(KEYS.join(","));
});

test("the main page of an account is looked at while an event of it cannot be stored, whichever process reads", async () => {
  await start({ quietMs: 100 });
  await until(() => tap.open() === 1);
  await postgres.sql(database, `ALTER TABLE appview.record ADD CONSTRAINT mistake CHECK (rkey <> '${KEYS[0]}')`);
  const queued = () => postgres.sql(database, "SELECT string_agg(did, ',') FROM appview.page_change");
  try {
    tap.write(DID, KEYS[0], REV, CARD, CID);
    tap.write(OTHER, KEYS[1], REV, CARD, CID);
    await until(async () => (await queued()) === DID);
  } finally {
    await postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT mistake");
    await postgres.sql(database, "DELETE FROM appview.page_change");
  }
});

// An account for each case: the reader of the case before may queue its own once more while it ends.
test.each([
  ["found right", "did:plc:cccccccccccccccccccccccc"],
  ["not readable", "did:plc:dddddddddddddddddddddddd"],
])(
  "a page is looked at less and less often, up to a limit, while the same event fails, and soon again for a new failure: %s",
  async (found, account) => {
    const compared: number[] = [];
    const { reader } = await start({
      quietMs: 100,
    });
    await until(() => tap.open() === 1);
    const backend = await postgres.connectAs(database, "backend", 1);
    ends.push(() => backend.close());
    const pages = createPageChanges(backend);
    const looks: number[] = [];
    let sent = 0;
    let version = "";
    /** Notes when the account was last asked to be compared. */
    const noteAsk = async () => {
      const now = await postgres.sql(database, `SELECT version FROM appview.comparison_due WHERE did = '${account}'`);
      if (now !== version) compared.push(performance.now());
      version = now;
    };
    /** Tap sends the event again and the page job runs, until the page was looked at `count` times. One look can answer two asks. */
    const lookedAt = (count: number) =>
      until(async () => {
        tap.resend();
        sent += 1;
        for (const did of (await pages.due(10)).filter((due) => due === account)) {
          const change = await pages.begin(did);
          if (change === null) continue;
          looks.push(performance.now());
          if (found === "found right") await pages.done(change);
        }
        await noteAsk();
        return looks.length >= count;
      });
    await postgres.sql(database, "ALTER TABLE appview.record ADD CONSTRAINT mistake CHECK (rev <> '3n3pfgfshrz2d')");
    try {
      const from = performance.now();
      tap.write(account, KEYS[0], REV, CARD, CID);
      await lookedAt(5);
      // 100, 200, 400, 800 and 1,600 ms.
      expect((looks.at(-1) ?? 0) - from).toBeGreaterThan(3_000);
      expect(sent).toBeGreaterThan(50);
      // Every look was asked for by the reader.
      expect(looks.length).toBeLessThanOrEqual(compared.length);
      // The longest wait: doubled four times, and no more.
      await lookedAt(6);
      const longest = (compared[5] ?? 0) - (compared[4] ?? 0);
      expect(longest).toBeGreaterThan(1_500);
      expect(longest).toBeLessThan(3_000);
      await postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT mistake");
      tap.resend();
      await until(() => tap.waiting() === 0 && reader.failing() === 0);
      await postgres.sql(
        database,
        "ALTER TABLE appview.record ADD CONSTRAINT mistake CHECK (rev <> '3n3pfgfshrz2e') NOT VALID",
      );
      // Still owed from the last failure of the event that is stored by now.
      await Bun.sleep(300);
      looks.length = 0;
      await postgres.sql(database, "DELETE FROM appview.page_change");
      const again = performance.now();
      tap.write(account, KEYS[1], "3n3pfgfshrz2e", CARD, CID);
      await lookedAt(1);
      expect((looks.at(-1) ?? 0) - again).toBeLessThan(3_000);
    } finally {
      await postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT IF EXISTS mistake");
      await postgres.sql(database, "DELETE FROM appview.page_change");
    }
  },
  30_000,
);

test("how much Tap still holds is counted, and left out when Tap does not say", async () => {
  const { reader } = await start({ waitingWithinMs: 200 });
  // It reads before the second one starts, which would otherwise take the turn now and then.
  await until(() => reader.reading() && tap.open() === 1);
  const second = await start();
  expect(await reader.waiting()).toBe(0);
  await postgres.sql(database, `ALTER TABLE appview.record ADD CONSTRAINT mistake CHECK (rkey <> '${KEYS[0]}')`);
  try {
    tap.write(DID, KEYS[0], REV, CARD, CID);
    tap.holdBack(2);
    expect(await reader.waiting()).toBe(3);
    // The one that waits for its turn has nothing to say about it.
    expect(await second.reader.waiting()).toBeUndefined();
    tap.holdBack(undefined);
    const from = performance.now();
    expect(await reader.waiting()).toBeUndefined();
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(reader.reading()).toBe(true);
  } finally {
    await postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT mistake");
  }
});

test("how long what waits has not become fewer is told by the one that reads alone, also when nobody asks", async () => {
  tap.holdBack(4_000);
  const first = await start({ countEveryMs: 50 });
  const { reader } = first;
  await until(() => reader.reading() && tap.open() === 1);
  const second = await start({ waitMs: 60_000 });
  await Bun.sleep(1_200);
  expect(await reader.counts()).toMatchObject({ indexWaiting: 4_000, indexBehindS: 1 });
  expect(await second.reader.counts()).toMatchObject({ indexReader: 0, indexBehindS: 0 });
  // It shrank for a while between two questions, which is what counts.
  tap.holdBack(3_000);
  await Bun.sleep(300);
  tap.holdBack(3_900);
  expect(await reader.counts()).toMatchObject({ indexWaiting: 3_900, indexBehindS: 0 });
  // The next one counts from when its turn began, not from when it began to wait for it.
  await first.stop();
  await until(() => second.reader.reading());
  expect(await second.reader.counts()).toMatchObject({ indexWaiting: 3_900, indexBehindS: 0 });
});

test("an account is compared though its event is sent again without a pause and fails each time, and that is one line", async () => {
  const warned: string[] = [];
  await start({
    quietMs: 500,
    log: { ...silent, warn: (event) => void warned.push(event) },
  });
  await until(() => tap.open() === 1);
  await postgres.sql(database, `ALTER TABLE appview.record ADD CONSTRAINT mistake CHECK (rkey <> '${KEYS[0]}')`);
  const again = setInterval(tap.resend, 50);
  try {
    tap.write(DID, KEYS[0], REV, CARD, CID);
    // And again while it goes on: a page may have been made private behind it since.
    await until(async () => (await due()) === DID);
    await postgres.sql(database, "DELETE FROM appview.comparison_due");
    await until(async () => (await due()) === DID);
    expect(warned).toEqual(["index.store_failed"]);
  } finally {
    clearInterval(again);
    await postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT mistake");
  }
});

const erase = (did: string) => postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${did}')`);
const comeBack = (did: string) => postgres.sql(database, `DELETE FROM app.erased_member WHERE did = '${did}'`);
const kept = () => postgres.sql(database, "SELECT count(*) FROM appview.left_repo");
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

test("Tap forgets the repo of an erased member, and forgets it again when it sends something of them", async () => {
  await start({ leftEveryMs: 50 });
  await until(() => tap.open() === 1);
  await erase(DID);
  await until(() => tap.told.length === 1);
  await Bun.sleep(200);
  expect(tap.told).toEqual([`remove ${DID}`]);
  tap.write(DID, KEYS[0], REV, CARD, CID);
  tap.write(OTHER, KEYS[1], REV, CARD, CID);
  await until(() => tap.told.length === 2);
  await Bun.sleep(200);
  expect(tap.told).toEqual([`remove ${DID}`, `remove ${DID}`]);
  expect(await stored()).toBe(KEYS[1]);
});

test("a member who comes back while nothing reads is followed from the start by the next reader", async () => {
  const first = await start({ leftEveryMs: 50 });
  await erase(DID);
  await until(() => tap.told.length === 1);
  await first.stop();
  await comeBack(DID);
  await start({ leftEveryMs: 50 });
  await until(async () => (await kept()) === "0");
  await Bun.sleep(200);
  expect(tap.told).toEqual([`remove ${DID}`, `remove ${DID}`, `add ${DID}`]);
});

test("a Tap that fails is told again until it takes it, and the channel is read meanwhile", async () => {
  const log: string[] = [];
  const note = (event: string) => void log.push(event);
  await start({ leftEveryMs: 50, log: { ...silent, info: note, warn: note } });
  tap.refuse(true);
  await erase(DID);
  await until(() => log.includes("index.repos_failed"));
  tap.write(OTHER, KEYS[0], REV, CARD, CID);
  await until(() => tap.waiting() === 0);
  tap.refuse(false);
  await until(() => tap.told.length === 1);
  tap.refuse(true);
  await comeBack(DID);
  await Bun.sleep(200);
  expect(await kept()).toBe("1");
  tap.refuse(false);
  await until(async () => (await kept()) === "0");
  expect(tap.told).toEqual([`remove ${DID}`, `remove ${DID}`, `add ${DID}`]);
});

test("a member who deleted their account and is back before anyone looked is followed from the start", async () => {
  await postgres.sql(
    database,
    `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
    VALUES ('${DID}', 'sh.unset.card', '${KEYS[0]}', '${CID}', '${REV}', '{}')`,
  );
  const backend = await postgres.connectAs(database, "backend", 1);
  try {
    await eraseRows(backend, { did: DID as Did });
    await comeBack(DID);
    await start({ leftEveryMs: 50 });
    await until(async () => tap.told.length > 0 && (await kept()) === "0");
    expect(tap.told).toEqual([`remove ${DID}`, `add ${DID}`]);
  } finally {
    await backend.close();
  }
});

test("a removal that happens in Tap only after the member was added again is made good", async () => {
  const added = () => tap.told.filter((what) => what.startsWith("add")).length;
  tap.holds(DID, 1);
  await start({ leftEveryMs: 50 });
  await erase(DID);
  await until(() => tap.told.length === 1);
  await comeBack(DID);
  await until(() => added() === 1);
  tap.removeLate(DID);
  await until(() => added() === 2);
  tap.reading(true);
  tap.write(DID, KEYS[0], REV, CARD, CID, false);
  await until(async () => (await stored()) === KEYS[0]);
  await Bun.sleep(200);
  // Something of it came in, but Tap has not read it to its end.
  expect(await kept()).toBe("1");
  tap.reading(false);
  await until(async () => (await kept()) === "0");
  expect(added()).toBe(2);
});

test("a member who is back is waited for until something of their repo has come in", async () => {
  tap.holds(DID, 1);
  await start({ leftEveryMs: 50 });
  await erase(DID);
  await until(() => tap.told.length === 1);
  await comeBack(DID);
  await until(() => tap.told.includes(`add ${DID}`));
  await Bun.sleep(200);
  expect(await kept()).toBe("1");
  tap.write(DID, KEYS[0], REV, CARD, CID, false);
  await until(async () => (await kept()) === "0");
});

test("removals that keep failing hold up nobody who is back", async () => {
  await start({ leftEveryMs: 50 });
  tap.refuse(OTHER);
  await erase(DID);
  await until(() => tap.told.length === 1);
  await erase(OTHER);
  await comeBack(DID);
  await until(() => tap.told.includes(`add ${DID}`));
  expect(tap.told).not.toContain(`remove ${OTHER}`);
  tap.refuse(false);
  await until(() => tap.told.includes(`remove ${OTHER}`));
});

test("a removal that happens after all of a returned member's records came in is made good as well", async () => {
  tap.holds(DID, 1);
  await start({ leftEveryMs: 50, returnWatchedMs: 1_000 });
  await erase(DID);
  await until(() => tap.told.length === 1);
  await comeBack(DID);
  await until(() => tap.told.includes(`add ${DID}`));
  tap.write(DID, KEYS[0], REV, CARD, CID, false);
  await until(() => tap.waiting() === 0);
  await Bun.sleep(200);
  tap.removeLate(DID);
  await until(() => tap.told.filter((what) => what === `add ${DID}`).length === 2);
});

test.each([
  ["fails", (did: string) => tap.refuse(did)],
  ["never comes", (did: string) => tap.silentAbout(did)],
])("one member whose answer always %s keeps no other from being settled, nor a removal", async (_what, spoil) => {
  const [LAST, GONE] = ["did:plc:cccccccccccccccccccccccc", "did:plc:dddddddddddddddddddddddd"];
  for (const did of [DID, OTHER, LAST])
    await postgres.sql(database, `INSERT INTO appview.left_repo (did, added_at) VALUES ('${did}', now())`);
  for (const did of [OTHER, LAST]) tap.follow(did);
  spoil(DID);
  await start({ leftEveryMs: 50, returnCheckMs: 200 });
  await until(async () => (await kept()) === "1");
  expect(await postgres.sql(database, "SELECT did FROM appview.left_repo")).toBe(DID);
  await erase(GONE);
  await until(() => tap.told.includes(`remove ${GONE}`));
});

describe("a card deleted since, whose older version Tap sends late", () => {
  const [DELETED, NEXT] = ["3n3pfgfshrz2e", "3n3pfgfshrz2f"] as const;
  /** What the index holds, and which of it nobody is shown. */
  const shown = () =>
    postgres.sql(
      database,
      "SELECT coalesce(string_agg(rkey || CASE WHEN unconfirmed THEN ' unseen' ELSE '' END, ',' ORDER BY rkey), '') FROM appview.record",
    );
  const settled = () => until(() => tap.waiting() === 0);
  async function writtenAndDeleted() {
    await until(() => tap.open() === 1);
    tap.write(DID, KEYS[0], REV, CARD, CID);
    tap.delete(DID, KEYS[0], DELETED, CARD.$type);
    await settled();
    expect(await shown()).toBe("");
  }
  /** Fails the write that would show the card, were it for a moment. */
  const neverShown = () =>
    postgres.sql(
      database,
      `ALTER TABLE appview.record ADD CONSTRAINT never_shown CHECK (unconfirmed OR rkey <> '${KEYS[0]}') NOT VALID`,
    );
  afterEach(() => postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT IF EXISTS never_shown"));

  test.each(["live", "read with the whole repo"])(
    "is shown to nobody under a new number, %s, and its account is due; others and newer cards are shown",
    async (how) => {
      const { reader } = await start();
      await writtenAndDeleted();
      await neverShown();
      tap.write(DID, KEYS[0], REV, CARD, CID, how === "live");
      tap.write(OTHER, KEYS[1], REV, CARD, CID);
      await settled();
      expect([await shown(), reader.failing()]).toEqual([`${KEYS[0]} unseen,${KEYS[1]}`, 0]);
      expect(await due(true)).toBe(DID);
      await postgres.sql(database, "DELETE FROM appview.record");
      tap.write(DID, KEYS[1], NEXT, CARD, CID);
      await settled();
      expect(await shown()).toBe(KEYS[1]);
    },
  );

  test("is not shown even for a moment as Tap restarts and sends both again, to the next reader either", async () => {
    const first = await start();
    await writtenAndDeleted();
    await neverShown();
    tap.restart();
    await until(() => tap.connections() === 2);
    await settled();
    expect([await shown(), first.reader.failing()]).toEqual(["", 0]);
    await first.stop();
    tap.restart();
    const next = await start();
    await until(() => tap.connections() === 3);
    await settled();
    expect([await shown(), next.reader.failing()]).toEqual(["", 0]);
  });

  test("is known by a delete of a card the index never had", async () => {
    await start();
    await until(() => tap.open() === 1);
    tap.delete(DID, KEYS[0], DELETED, CARD.$type);
    tap.write(DID, KEYS[0], REV, CARD, CID);
    await settled();
    expect(await shown()).toBe(`${KEYS[0]} unseen`);
  });

  test("waits also once a member who came back is followed again, with the repo as Tap has read it", async () => {
    await start({ leftEveryMs: 50 });
    await erase(DID);
    await until(() => tap.told.length === 1);
    await comeBack(DID);
    tap.at(DID, DELETED);
    await until(async () => (await kept()) === "0");
    await neverShown();
    tap.write(DID, KEYS[0], REV, CARD, CID);
    tap.write(DID, KEYS[1], NEXT, CARD, CID);
    await settled();
    expect(await shown()).toBe(`${KEYS[0]} unseen,${KEYS[1]}`);
  });

  test("keeps a member who came back until Tap says how far it has read their repo", async () => {
    await start({ leftEveryMs: 50 });
    await erase(DID);
    await until(() => tap.told.length === 1);
    await comeBack(DID);
    tap.at(DID, "");
    await until(() => tap.told.includes(`add ${DID}`));
    await Bun.sleep(300);
    expect(await kept()).toBe("1");
    tap.at(DID, DELETED);
    await until(async () => (await kept()) === "0");
  });

  test("waits in place of a card of a member who came back, when it has other content", async () => {
    await start({ leftEveryMs: 60_000 });
    await until(() => tap.open() === 1);
    tap.write(DID, KEYS[0], REV, CARD, CID);
    await settled();
    await postgres.sql(database, `INSERT INTO appview.left_repo (did, added_at) VALUES ('${DID}', now())`);
    tap.write(DID, KEYS[0], REV, CARD, CID);
    await settled();
    expect(await shown()).toBe(KEYS[0]);
    tap.write(DID, KEYS[0], DELETED, CARD, "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku");
    await settled();
    expect(await shown()).toBe(`${KEYS[0]} unseen`);
  });

  test("waits also for a member who came back, of whom the index forgot all, and once their repo is read again", async () => {
    await start({ leftEveryMs: 60_000 });
    await writtenAndDeleted();
    const backend = await postgres.connectAs(database, "backend", 1);
    await eraseRows(backend, { did: DID as Did });
    await backend.close();
    expect(await postgres.sql(database, "SELECT count(*) FROM appview.deletion")).toBe("0");
    await comeBack(DID);
    tap.write(DID, KEYS[0], REV, CARD, CID, false);
    await settled();
    expect(await shown()).toBe(`${KEYS[0]} unseen`);
    // Not only once the repo is likely to have come in whole: until then nobody finds them.
    const soon = "SELECT due_at < now() + interval '6 seconds' FROM appview.comparison_due";
    expect(await postgres.sql(database, soon)).toBe("t");
    // Once Tap was told to read the repo anew, what is newer than that is no older write.
    await postgres.sql(database, "UPDATE appview.left_repo SET added_at = now() - interval '1 minute'");
    tap.write(DID, KEYS[1], newRecordKey(), CARD, CID);
    await settled();
    expect(await shown()).toBe(`${KEYS[0]} unseen,${KEYS[1]}`);
  });
});
