// The AppView index as the indexer writes it, in Postgres (schema appview), as role `indexer`. Tap delivers at least
// once and in order per repo, so each write is idempotent and a revision older than the stored one changes nothing
// (TIDs sort as strings). A record of a DID whose unset.sh account was erased (app.erased_member) is not stored, and an
// account its host deleted loses its records. An event that says an inactive account is active only has its PDS asked
// (account-checks.ts), which lifts it.
// shortcut: a delete leaves nothing behind, so an older create replayed after it brings the record back until its delete
// is replayed too. Tap replays up to 10 s of acknowledged events when it is killed, since it keeps acks in batches.
// Keep a deleted revision per account before the indexer reads any feed that replays more.
// Raw SQL where a write depends on another table or on the row it replaces, and for the row lock.
import { createDb, type Db, type Pool, type Tx } from "@unset-sh/db";
import { appviewComparison, appviewPageChange, appviewReaderTurn, appviewRecord } from "@unset-sh/db/schema";
import { and, eq, gt, inArray, lt, lte, or, sql } from "drizzle-orm";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import { asIndexed, isMainPage, type TapEvent } from "../tap/event.ts";
import { PUBLIC_RECORDS } from "../tap/public-records.ts";

type RecordEvent = Omit<Extract<TapEvent, { type: "record" }>, "id" | "type" | "reread">;

type RecordKey = Pick<RecordEvent, "collection" | "rkey">;

/** A record as the member's PDS lists it. */
export type ListedRecord = RecordKey & { readonly cid: string; readonly value: unknown };

/** The most the role waits for a lock and for a statement; what is left of a comparison's time may be less. */
const [LOCK_MS, STATEMENT_MS] = [3_000, 5_000];

/** When a comparison ends: once `signal` aborts, or at `until` on `performance.now()`'s clock. */
type Limit = { readonly signal: AbortSignal; readonly until: number };

const outOfTime = () => new Error("the comparison is out of time");

/** Throws once `limit` is reached, else has the next statement of `tx` end by then, whatever it waits for. */
async function within({ signal, until }: Limit, tx: Tx): Promise<void> {
  signal.throwIfAborted();
  const left = Math.ceil(until - performance.now());
  if (left <= 0) throw outOfTime();
  if (left >= STATEMENT_MS) return;
  await tx.execute(sql`
    SELECT set_config('lock_timeout', ${`${Math.min(left, LOCK_MS)}ms`}, true),
           set_config('statement_timeout', ${`${left}ms`}, true)`);
}

/**
 * Runs `work` in a transaction, and throws once `limit` is reached, a wait for a connection included. Bun.sql has no
 * limit on that wait and cannot take it back, so the transaction may still begin later; it then ends at once.
 */
async function transactionWithin<T>(db: Db, limit: Limit, work: (tx: Tx) => Promise<T>): Promise<T> {
  const { signal, until } = limit;
  signal.throwIfAborted();
  const over = Promise.withResolvers<never>();
  const abort = () => over.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => over.reject(outOfTime()), Math.max(0, until - performance.now()));
  try {
    const transaction = db.transaction(async (tx) => {
      await within(limit, tx);
      return await work(tx);
    });
    return await Promise.race([transaction, over.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

/** Stores `event` unless the index has a newer revision; returns whether it changed anything. */
async function writeRecord(db: Tx, event: RecordEvent, limit?: Limit): Promise<boolean> {
  if (limit) await within(limit, db);
  const { did, collection, rkey, rev, write } = event;
  const written =
    write.action === "delete"
      ? await db.execute(sql`
          DELETE FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey} AND rev <= ${rev} RETURNING 1`)
      : await db.execute(sql`
          INSERT INTO appview.record (did, collection, rkey, cid, rev, value, indexed_at)
          SELECT ${did}, ${collection}, ${rkey}, ${write.cid}, ${rev}, ${sql.param(write.value)}::jsonb, now()
          WHERE app.hold_account(${did}) <> 'gone'
          ON CONFLICT (did, collection, rkey) DO UPDATE
            SET cid = EXCLUDED.cid, rev = EXCLUDED.rev, value = EXCLUDED.value, indexed_at = now()
            WHERE appview.record.rev <= EXCLUDED.rev
          RETURNING 1`);
  return written.length > 0;
}

/** The account's lock, before any row of theirs: an erasure takes it first too, and then deletes the rows. */
const holdAccount = (tx: Tx, did: string) => tx.execute(sql`SELECT app.hold_account(${did})`);

/** `writeRecord` for a main page; a change of who may see it is queued for the page job in the same transaction. */
async function writeMainPage(tx: Tx, event: RecordEvent, limit?: Limit): Promise<void> {
  if (limit) await within(limit, tx);
  const { did, collection, rkey, write } = event;
  const [prior] = await tx.execute<{ visibility: unknown }>(sql`
    SELECT value->'visibility' AS visibility FROM appview.record
    WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey}
    FOR UPDATE`);
  const changed = await writeRecord(tx, event, limit);
  const next = write.action === "delete" ? undefined : (write.value as { visibility?: unknown }).visibility;
  if (changed && (prior === undefined || !Bun.deepEquals(prior.visibility ?? undefined, next))) {
    if (limit) await within(limit, tx);
    await tx
      .insert(appviewPageChange)
      .values({ did })
      .onConflictDoUpdate({
        target: appviewPageChange.did,
        set: { dueAt: sql`now()`, attempts: 0, version: sql`pg_catalog.gen_random_uuid()` },
      });
  }
}

/** Puts the rows at `keys`, which the caller holds, at the revision `rev`. */
async function restamp(tx: Tx, did: string, keys: readonly RecordKey[], rev: string, limit: Limit) {
  await within(limit, tx);
  const list = (values: readonly string[]) => sql`${sql.param([...values])}::text[]`;
  await tx.execute(sql`
    UPDATE appview.record r SET rev = ${rev}
    FROM unnest(${list(keys.map(({ collection }) => collection))}, ${list(keys.map(({ rkey }) => rkey))})
      AS k (collection, rkey)
    WHERE r.did = ${did} AND r.collection = k.collection AND r.rkey = k.rkey AND r.rev <> ${rev}`);
}

/** The one channel there is, Tap's. */
const CHANNEL = "tap";
/** The one pass over accounts there is, over everyone. */
const PASS = "everyone";
/** Rows a comparison reads and changes in one transaction. */
const COMPARED = 100;
/**
 * A row stored this long ago at a later revision than the PDS has now is of a repo that was put back to an earlier state:
 * a repo's revision only grows otherwise (atproto.com/specs/repository). Longer than reading and comparing one takes, so
 * a write made meanwhile is never taken for one, nor is a PDS that answers a little behind.
 */
const PUT_BACK_AFTER = sql`now() - interval '1 hour'`;

/** This process has lost the channel to another one, or its lock with nobody there yet: it stores nothing any more. */
export class ReaderReplacedError extends Error {
  override readonly name = "ReaderReplacedError";
}

export type IndexWriter = ReturnType<typeof createIndexWriter>;

export function createIndexWriter(pool: Pool) {
  const db = createDb(pool);
  /**
   * Stores `event` in the turn `turn`. The turn's row stays locked until the transaction ends, so a later reader begins
   * only once this write has landed, and a write that comes after that finds another turn there and is refused.
   */
  const applyIn = (turn: bigint, event: TapEvent): Promise<void> =>
    db.transaction(async (tx) => {
      const [mine] = await tx
        .select({ turn: appviewReaderTurn.turn })
        .from(appviewReaderTurn)
        .where(and(eq(appviewReaderTurn.channel, CHANNEL), eq(appviewReaderTurn.turn, turn)))
        .for("share");
      if (mine === undefined) throw new ReaderReplacedError();
      if (event.type === "record") {
        await holdAccount(tx, event.did);
        await (isMainPage(event.collection, event.rkey) ? writeMainPage(tx, event) : writeRecord(tx, event));
        return;
      }
      await tx.execute(sql`
        INSERT INTO appview.account AS a (did, handle, active, status, updated_at)
        SELECT ${event.did}, ${event.handle}, ${event.active}, ${event.status}, now()
         WHERE app.hold_account(${event.did}) <> 'gone'
        ON CONFLICT (did) DO UPDATE
          SET handle = EXCLUDED.handle, updated_at = now(), check_attempts = 0,
            active = a.active AND EXCLUDED.active,
            status = CASE WHEN EXCLUDED.active AND NOT a.active THEN a.status ELSE EXCLUDED.status END,
            check_due_at = CASE WHEN EXCLUDED.active AND NOT a.active THEN now() END`);
      if (event.status === "deleted") await tx.delete(appviewRecord).where(eq(appviewRecord.did, event.did));
    });
  return {
    /**
     * Has the page job look at the main page of `did` at once, also when a try at it is running or it waits for a later
     * one: an event of that account cannot be stored, and what comes after it, a page made private included, waits with
     * Tap. The tries so far still count. The caller spaces its doubts (wiring/index-reader.ts), which bounds the looks.
     */
    async doubt(did: string): Promise<void> {
      await db.execute(sql`
        INSERT INTO appview.page_change (did)
        SELECT ${did} WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
        ON CONFLICT (did) DO UPDATE SET due_at = now(), version = pg_catalog.gen_random_uuid()`);
    },

    /**
     * Begins a reader's turn, once the last write of the one before has landed. `apply` stores events until the next
     * turn. `held` says whether this process still holds the channel's lock. It is asked after the current turn was
     * read, and only that turn is followed: whoever has taken the lock since has another one by the time a late caller
     * writes, or takes theirs after it.
     */
    async takeTurn(held: () => Promise<boolean>): Promise<{ readonly apply: (event: TapEvent) => Promise<void> }> {
      await db.insert(appviewReaderTurn).values({ channel: CHANNEL, turn: 0n }).onConflictDoNothing();
      for (;;) {
        const [current] = await db
          .select({ turn: appviewReaderTurn.turn })
          .from(appviewReaderTurn)
          .where(eq(appviewReaderTurn.channel, CHANNEL));
        if (current === undefined) throw new Error("the channel has no turn");
        if (!(await held())) throw new ReaderReplacedError();
        const turn = current.turn + 1n;
        const taken = await db
          .update(appviewReaderTurn)
          .set({ turn })
          .where(and(eq(appviewReaderTurn.channel, CHANNEL), eq(appviewReaderTurn.turn, current.turn)))
          .returning({ turn: appviewReaderTurn.turn });
        if (taken.length > 0) return { apply: (event) => applyIn(turn, event) };
      }
    },

    /**
     * The next `count` accounts after `after` with records here, `upTo` the last of them when given, but for those whose
     * host does not serve them.
     */
    async accounts(after: string, count: number, limit: Limit, upTo?: string): Promise<readonly string[]> {
      const rows = await transactionWithin(db, limit, (tx) =>
        tx.execute<{ did: string }>(sql`
        SELECT DISTINCT r.did FROM appview.record r
        WHERE r.did > ${after} ${upTo === undefined ? sql`` : sql`AND r.did <= ${upTo}`}
          AND NOT EXISTS (SELECT 1 FROM appview.account a WHERE a.did = r.did AND NOT a.active)
        ORDER BY r.did LIMIT ${count}`),
      );
      return rows.map(({ did }) => did);
    },

    /** The account up to which the pass over everyone had come when it was cut off; undefined once one went through. */
    async reached(limit: Limit): Promise<string | undefined> {
      const [pass] = await transactionWithin(db, limit, (tx) =>
        tx.select({ did: appviewComparison.did }).from(appviewComparison).where(eq(appviewComparison.pass, PASS)),
      );
      return pass?.did;
    },

    /** Notes how far the pass over everyone has come, or with no `did` that it went through. */
    async reach(did: string | undefined, limit: Limit): Promise<void> {
      await transactionWithin(db, limit, async (tx) => {
        if (did === undefined) return void (await tx.delete(appviewComparison).where(eq(appviewComparison.pass, PASS)));
        await tx
          .insert(appviewComparison)
          .values({ pass: PASS, did })
          .onConflictDoUpdate({ target: appviewComparison.pass, set: { did } });
      });
    },

    /** The collections `did` has records of here: what a comparison has to list. */
    async collectionsOf(did: string, limit: Limit): Promise<readonly string[]> {
      const rows = await transactionWithin(db, limit, (tx) =>
        tx
          .selectDistinct({ collection: appviewRecord.collection })
          .from(appviewRecord)
          .where(eq(appviewRecord.did, did)),
      );
      return rows.map(({ collection }) => collection);
    },

    /**
     * How many of `listed`, as for `compare`, the index has not got. One it would refuse is not missing. Ask before
     * `compare`, which may take an account's last row: an account without any is not looked at again.
     */
    async missing(
      did: string,
      collections: readonly string[],
      listed: readonly ListedRecord[],
      limit: Limit,
    ): Promise<number> {
      const here = await transactionWithin(db, limit, (tx) =>
        tx
          .select({ collection: appviewRecord.collection, rkey: appviewRecord.rkey })
          .from(appviewRecord)
          .where(and(eq(appviewRecord.did, did), inArray(appviewRecord.collection, [...collections]))),
      );
      const known = new Set(here.map(({ collection, rkey }) => `${collection}/${rkey}`));
      return listed.filter(
        ({ collection, rkey, cid, value }) =>
          !known.has(`${collection}/${rkey}`) &&
          PUBLIC_RECORDS.has(collection) &&
          asIndexed(collection, rkey, { action: "update", cid, value: value as object }).action !== "delete",
      ).length;
    },

    /**
     * Whether the main page here is of a later revision than `rev`, so a comparison at `rev` says nothing about it: it
     * was written since, or the repo was put back to an earlier state and goes on from there.
     */
    async pageAfter(did: string, rev: string, limit: Limit): Promise<boolean> {
      const rows = await transactionWithin(db, limit, (tx) =>
        tx
          .select({ rev: appviewRecord.rev })
          .from(appviewRecord)
          .where(
            and(
              eq(appviewRecord.did, did),
              eq(appviewRecord.collection, PAGE_COLLECTION),
              eq(appviewRecord.rkey, MAIN_PAGE),
              gt(appviewRecord.rev, rev),
            ),
          ),
      );
      return rows.length > 0;
    },

    /**
     * Makes the index's records of `did` in `collections` what the PDS had at `rev`: `listed`, every record it holds in
     * them. Tap never reports some deletes (indigo #1561) nor what it could not check. A write newer than `rev` is
     * left alone unless it is from before the repo was put back (`PUT_BACK_AFTER`), and one of a type that is not public
     * goes. A row that is right is now known to be so at `rev`, so a
     * late write from in between does not replace it. A record missing here is not added: a delete Tap reported since
     * `rev` leaves nothing to tell it by.
     * Each transaction takes some of the rows, and each change is right by itself. Once `limit` is reached this throws,
     * a wait for a connection or for someone else's lock included, and the next comparison does the rest.
     */
    async compare(
      did: string,
      rev: string,
      collections: readonly string[],
      listed: readonly ListedRecord[],
      limit: Limit,
    ): Promise<{ readonly removed: number; readonly corrected: number }> {
      const there = new Map(listed.map((record) => [`${record.collection}/${record.rkey}`, record]));
      const done = { removed: 0, corrected: 0 };
      /** Compares the next rows after `after` in one transaction; the last of them, or undefined at the end. */
      const some = async (after: RecordKey | undefined): Promise<RecordKey | undefined> => {
        const changed = { removed: 0, corrected: 0 };
        const last = await transactionWithin(db, limit, async (tx) => {
          await holdAccount(tx, did);
          const rows = await tx
            .select({
              collection: appviewRecord.collection,
              rkey: appviewRecord.rkey,
              cid: appviewRecord.cid,
              later: sql<boolean>`${appviewRecord.rev} > ${rev}`,
            })
            .from(appviewRecord)
            .where(
              and(
                eq(appviewRecord.did, did),
                or(lte(appviewRecord.rev, rev), lt(appviewRecord.indexedAt, PUT_BACK_AFTER)),
                inArray(appviewRecord.collection, [...collections]),
                after &&
                  sql`(${appviewRecord.collection}, ${appviewRecord.rkey}) > (${after.collection}, ${after.rkey})`,
              ),
            )
            .orderBy(appviewRecord.collection, appviewRecord.rkey)
            .limit(COMPARED)
            .for("update");
          const putBack = rows.filter(({ later }) => later);
          // First, as nothing is written over a later revision.
          if (putBack.length > 0) await restamp(tx, did, putBack, rev, limit);
          const right: RecordKey[] = [];
          for (const { collection, rkey, cid } of rows) {
            const now = there.get(`${collection}/${rkey}`);
            if (now?.cid === cid && PUBLIC_RECORDS.has(collection)) {
              right.push({ collection, rkey });
              continue;
            }
            const write =
              now === undefined
                ? ({ action: "delete" } as const)
                : asIndexed(collection, rkey, { action: "update", cid: now.cid, value: now.value as object });
            const event = { did, collection, rkey, rev, write };
            await (isMainPage(collection, rkey) ? writeMainPage(tx, event, limit) : writeRecord(tx, event, limit));
            changed[write.action === "delete" ? "removed" : "corrected"] += 1;
          }
          if (right.length > 0) await restamp(tx, did, right, rev, limit);
          return rows.length < COMPARED ? undefined : rows.at(-1);
        });
        done.removed += changed.removed;
        done.corrected += changed.corrected;
        return last;
      };
      let after: RecordKey | undefined;
      do after = await some(after);
      while (after !== undefined);
      return done;
    },
  };
}
