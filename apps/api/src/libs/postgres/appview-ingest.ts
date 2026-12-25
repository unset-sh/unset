// The AppView index as the indexer writes it, in Postgres (schema appview), as role `indexer`. Tap delivers at least
// once and in order per repo, so each write is idempotent and a revision older than the stored one changes nothing
// (TIDs sort as strings). A record of a DID whose unset.sh account was erased (app.erased_member) is not stored, and an
// account its host deleted loses its records. An event that says an inactive account is active only has its PDS asked
// (account-checks.ts), which lifts it.
// Tap can send an older write after a newer delete: again after it restarted, or under a new number when it reads a repo
// afresh (indigo 4f47add4 cmd/tap/resyncer.go compares no revision and sends no deletes, #1561). So the revision of an
// account's last delete is kept (appview.deletion), and a write at or below it is stored as unconfirmed: nobody is shown
// it (appview-index.ts), and the account's PDS is asked.
// Raw SQL where a write depends on another table or on the row it replaces, and for the row lock.
import { createDb, type Db, type Pool, type Tx } from "@unset-sh/db";
import { appviewComparison, appviewPageChange, appviewReaderTurn, appviewRecord } from "@unset-sh/db/schema";
import { and, eq, gt, inArray, lt, lte, or, sql } from "drizzle-orm";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import { namesLevel, MAIN_PAGE, narrows, PAGE_COLLECTION, readVisibility } from "../../shared/documents/visibility.ts";
import { revisionTime } from "../atproto/revision.ts";
import { asIndexed, isMainPage, type TapEvent } from "../tap/event.ts";
import { PUBLIC_RECORDS } from "../tap/public-records.ts";

type RecordEvent = Omit<Extract<TapEvent, { type: "record" }>, "id" | "type">;

type RecordKey = Pick<RecordEvent, "collection" | "rkey">;

/** A record as the member's PDS lists it. */
export type ListedRecord = RecordKey & { readonly cid: string; readonly value: unknown };

/** The most the role waits for a lock and for a statement; what is left of a comparison's time may be less. */
const [LOCK_MS, STATEMENT_MS] = [3_000, 5_000];

/** When a comparison ends: once `signal` aborts, or at `until` on `performance.now()`'s clock. */
export type Limit = { readonly signal: AbortSignal; readonly until: number };

/** An account whose repo Tap reads afresh is compared this long after the first event of it: more is still coming in. */
const QUIET_MS = 30_000;
/** The same for one with a record that waits to be confirmed. Its delete, if Tap sends that again too, comes right behind. */
const MARKED_QUIET_MS = 5_000;

/** How far the clock of a member's PDS may be ahead of ours. */
const CLOCKS_APART = "5 seconds";

const outOfTime = () => new Error("the comparison is out of time");

/** Throws once `limit` is reached, else has the next statement of `tx` end by then, whatever it waits for. */
export async function within({ signal, until }: Limit, tx: Tx): Promise<void> {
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
export async function transactionWithin<T>(db: Db, limit: Limit, work: (tx: Tx) => Promise<T>): Promise<T> {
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

/**
 * Until the transaction ends, `did` is alone with it: the lock an erasure takes (access-ended.ts `holdingAccounts`), which
 * the role `indexer` may take only through this function of `migrator` (packages/db/src/public-rights.ts).
 */
export const holdingRecords = (did: string) => sql`SELECT appview.hold_records(${did})`;

/** What a write did: nothing where the index has a newer revision. */
type Written = "nothing" | "written" | "unconfirmed";

/** Whether a write of `rev` may be older than what `did` deleted since. */
const deletedSince = (did: string, rev: string) =>
  sql`EXISTS (SELECT 1 FROM appview.deletion x WHERE x.did = ${did} AND x.rev >= ${rev})`;
/**
 * The same for a member who deleted their account here and came back, of whom the index knows no delete, or whose repo
 * Tap is told to read anew: until it was told, and for what is older than that, by the clock of the member's PDS.
 */
const beforeReadAnew = (did: string, rev: string) => sql`EXISTS (
  SELECT 1 FROM appview.left_repo l WHERE l.did = ${did} AND (l.added_at IS NULL
    OR l.added_at > to_timestamp(${revisionTime(rev)}::float8) - ${CLOCKS_APART}::interval))`;

/** Whether it is what waits to be confirmed already, sent once more: that says nothing new. */
const waitsAlready = ({ did, collection, rkey, rev }: RecordEvent) => sql`EXISTS (
  SELECT 1 FROM appview.record w
  WHERE w.did = ${did} AND w.collection = ${collection} AND w.rkey = ${rkey} AND w.rev = ${rev} AND w.unconfirmed)`;

/** The version there stays, and nothing new was seen of it: it is there for as long as it was. */
const STAYS = sql`r.cid = EXCLUDED.cid AND NOT r.unconfirmed AND NOT EXCLUDED.seen_live`;

/**
 * Stores `event` unless the index has a newer revision. What may be deleted since is left unconfirmed, but for a record
 * that is here, confirmed and of the same content. With `known` its PDS has just said it: nothing is in doubt. Run it with the
 * account held (`holdingRecords`), so that no delete comes in between.
 */
async function writeRecord(db: Tx, event: RecordEvent, limit?: Limit, known = false): Promise<Written> {
  if (limit) await within(limit, db);
  const { did, collection, rkey, rev, write } = event;
  const live = !known && event.reread !== true;
  const [row] =
    write.action === "delete"
      ? await db.execute<{ unconfirmed: boolean }>(sql`
          DELETE FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey} AND rev <= ${rev}
          RETURNING false AS unconfirmed`)
      : await db.execute<{ unconfirmed: boolean }>(sql`
          INSERT INTO appview.record AS r
            (did, collection, rkey, cid, rev, value, indexed_at, unconfirmed, since_rev, seen_live)
          SELECT ${did}, ${collection}, ${rkey}, ${write.cid}, ${rev}, ${sql.param(write.value)}::jsonb, now(),
            doubt, CASE WHEN NOT doubt THEN ${rev} END, ${live}::boolean AND NOT doubt
          FROM (SELECT NOT ${known}::boolean AND (${deletedSince(did, rev)} OR ${beforeReadAnew(did, rev)}
            OR ${waitsAlready(event)}) AS doubt) d
          WHERE app.hold_account(${did}) <> 'gone'
          ON CONFLICT (did, collection, rkey) DO UPDATE
            SET cid = EXCLUDED.cid, rev = EXCLUDED.rev, value = EXCLUDED.value, indexed_at = now(),
              unconfirmed = EXCLUDED.unconfirmed AND (r.unconfirmed OR r.cid <> EXCLUDED.cid),
              since_rev = CASE WHEN ${STAYS} THEN r.since_rev ELSE EXCLUDED.since_rev END,
              seen_live = CASE WHEN ${STAYS} THEN r.seen_live ELSE EXCLUDED.seen_live END
            WHERE r.rev <= EXCLUDED.rev
          RETURNING r.unconfirmed`);
  if (row === undefined) return "nothing";
  return row.unconfirmed ? "unconfirmed" : "written";
}

/** `writeRecord` for a main page; a change of who may see it is queued for the page job in the same transaction. */
async function writeMainPage(tx: Tx, event: RecordEvent, limit?: Limit, known = false): Promise<Written> {
  if (limit) await within(limit, tx);
  const { did, collection, rkey, write } = event;
  const [prior] = await tx.execute<{ value: unknown }>(sql`
    SELECT value FROM appview.record
    WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey}
    FOR UPDATE`);
  const written = await writeRecord(tx, event, limit, known);
  const next = write.action === "delete" ? null : write.value;
  // Its cards ask whether it names a level at all (`cardsLevel`), others only which.
  const same = (was: unknown) => readVisibility(was) === readVisibility(next) && namesLevel(was) === namesLevel(next);
  if (written !== "nothing" && (prior === undefined || !same(prior.value))) await pageChanged(tx, did, limit);
  return written;
}

/** Whether the main page of `did` here is for more people than `value` is. */
async function narrowsPage(tx: Tx, did: string, value: unknown, limit: Limit): Promise<boolean> {
  await within(limit, tx);
  const [page] = await tx
    .select({ value: appviewRecord.value })
    .from(appviewRecord)
    .where(
      and(eq(appviewRecord.did, did), eq(appviewRecord.collection, PAGE_COLLECTION), eq(appviewRecord.rkey, MAIN_PAGE)),
    );
  return page !== undefined && narrows(readVisibility(page.value), readVisibility(value));
}

/** Has the page job read the page of `did` from its PDS. */
async function pageChanged(tx: Tx, did: string, limit?: Limit): Promise<void> {
  if (limit) await within(limit, tx);
  await tx
    .insert(appviewPageChange)
    .values({ did })
    .onConflictDoUpdate({
      target: appviewPageChange.did,
      set: { dueAt: sql`now()`, attempts: 0, version: sql`pg_catalog.gen_random_uuid()` },
    });
}

/** Notes that `did` deleted something at `rev`. What is noted only rises. */
export async function noteDeletion(tx: Tx, did: string, rev: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO appview.deletion AS d (did, rev)
    SELECT ${did}, ${rev} WHERE app.hold_account(${did}) <> 'gone'
    ON CONFLICT (did) DO UPDATE SET rev = EXCLUDED.rev WHERE d.rev < EXCLUDED.rev`);
}

/**
 * Has `did` compared `afterMs` from now at the latest. An earlier time stays, however much comes in meanwhile, and so
 * does the wait after a PDS that did not answer; a comparison under way learns that it is not the last.
 */
async function askComparison(db: Db | Tx, did: string, afterMs: number): Promise<void> {
  await db.execute(sql`
    INSERT INTO appview.comparison_due AS d (did, due_at)
    SELECT ${did}, now() + ${afterMs} * interval '1 millisecond' WHERE app.hold_account(${did}) <> 'gone'
    ON CONFLICT (did) DO UPDATE SET version = pg_catalog.gen_random_uuid(),
      due_at = CASE WHEN d.attempts = 0 THEN LEAST(d.due_at, EXCLUDED.due_at) ELSE d.due_at END`);
}

/** Has the records of `did` that wait confirmed, if any do, by what its PDS says from now on: an answer under way is void. */
async function askForWaiting(tx: Tx, did: string): Promise<void> {
  const waits = await tx.execute(sql`SELECT 1 FROM appview.record WHERE did = ${did} AND unconfirmed LIMIT 1`);
  if (waits.length > 0) await askComparison(tx, did, MARKED_QUIET_MS);
}

/**
 * Takes back that the records of `did` are confirmed: their account is not where Tap hears of it, or may not have been.
 * Its page is read from its PDS, and search leaves it out, until each is confirmed there. Run it with the account held.
 */
async function distrustRecords(tx: Tx, did: string): Promise<void> {
  await tx.execute(sql`
    UPDATE appview.record SET unconfirmed = true, since_rev = NULL, seen_live = false
    WHERE did = ${did} AND NOT unconfirmed`);
  await askForWaiting(tx, did);
}

/** The collections and keys of `keys`, as two columns. */
function unnested(keys: readonly RecordKey[]) {
  const list = (values: readonly string[]) => sql`${sql.param([...values])}::text[]`;
  return sql`unnest(${list(keys.map(({ collection }) => collection))}, ${list(keys.map(({ rkey }) => rkey))})`;
}

/** Puts the rows at `keys`, which the caller holds, at the revision `rev`, which their PDS is at. */
async function restamp(tx: Tx, did: string, keys: readonly RecordKey[], rev: string, limit: Limit) {
  await within(limit, tx);
  await tx.execute(sql`
    UPDATE appview.record r SET rev = ${rev}
    FROM ${unnested(keys)} AS k (collection, rkey)
    WHERE r.did = ${did} AND r.collection = k.collection AND r.rkey = k.rkey AND r.rev <> ${rev}`);
}

/** A record that may be deleted, as the index has it. */
export type Unconfirmed = RecordKey & { readonly rev: string };
/** What a PDS has at a record, undefined for nothing, and the revision its repo was at just before. */
export type Answer = { readonly cid: string | undefined; readonly rev: string };
/**
 * `stale`: nothing was done, as Tap has sent one of the account again since its PDS was asked, or the PDS is at a state
 * from before the record, or from before something was deleted that it says is there.
 */
export type Settled = "shown" | "removed" | "changed" | "stale";

/**
 * Settles `record` of `did` by what its PDS has there: `cid`, or undefined when it said that there is nothing, with the
 * repo at the revision `rev` or later. `asked` is the version of the account's row in appview.comparison_due before it was asked. The one rule for this
 * (appview.settle_unconfirmed), whoever asked.
 */
export async function settleUnconfirmed(
  db: Db | Tx,
  did: string,
  asked: string | undefined,
  { collection, rkey, rev }: Unconfirmed,
  there: Answer,
): Promise<Settled> {
  const [row] = await db.execute<{ settled: Exclude<Settled, "stale"> | null }>(sql`
    SELECT appview.settle_unconfirmed(${did}, ${asked ?? null}::uuid, ${collection}, ${rkey}, ${rev},
      ${there.rev}, ${there.cid ?? null})
      AS settled`);
  return row?.settled ?? "stale";
}

/** The one channel there is, Tap's. */
const CHANNEL = "tap";
/** The one pass over accounts there is, over everyone. */
const PASS = "everyone";
/** Rows a comparison reads and changes in one transaction. */
const COMPARED = 100;
/**
 * A row stored this long ago at a later revision than the PDS has now was not written since it was read: the repo was put
 * back to an earlier state, or the PDS answers from an old copy (a repo's revision only grows otherwise,
 * atproto.com/specs/repository). Longer than reading and comparing one takes, so a write made meanwhile is never taken for one.
 */
const PUT_BACK_AFTER = sql`now() - interval '1 hour'`;

/** This process has lost the channel to another one, or its lock with nobody there yet: it stores nothing any more. */
export class ReaderReplacedError extends Error {
  override readonly name = "ReaderReplacedError";
}

export type IndexWriter = ReturnType<typeof createIndexWriter>;

export function createIndexWriter(pool: Pool, { quietMs = QUIET_MS }: { readonly quietMs?: number } = {}) {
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
      // One at a time for an account, with its comparison and its erasure, before any row of theirs: an erasure takes it
      // first too, and then deletes the rows.
      await tx.execute(holdingRecords(event.did));
      if (event.type === "record") {
        const write = isMainPage(event.collection, event.rkey) ? writeMainPage : writeRecord;
        const written = await write(tx, event);
        if (event.write.action === "delete") await noteDeletion(tx, event.did, event.rev);
        // One that was closed or deleted here may be back: the page job looks (shared/documents/put-back.ts).
        if (written === "written" && event.reread === true && event.collection === CARD_COLLECTION)
          await pageChanged(tx, event.did);
        if (written === "unconfirmed") await askComparison(tx, event.did, Math.min(quietMs, MARKED_QUIET_MS));
        // Of a repo read afresh the deletes never come.
        else if (event.reread === true) await askComparison(tx, event.did, quietMs);
        return;
      }
      await tx.execute(sql`
        INSERT INTO appview.account AS a (did, handle, active, status, updated_at)
        SELECT ${event.did}, ${event.handle}, ${event.active}, ${event.status}, now()
         WHERE app.hold_account(${event.did}) <> 'gone'
        ON CONFLICT (did) DO UPDATE
          SET handle = CASE WHEN ${event.handleUnknown === true} THEN a.handle ELSE EXCLUDED.handle END, updated_at = now(), check_attempts = 0,
            active = a.active AND EXCLUDED.active,
            status = CASE WHEN EXCLUDED.active AND NOT a.active THEN a.status ELSE EXCLUDED.status END,
            check_due_at = CASE WHEN EXCLUDED.active AND NOT a.active THEN now() END`);
      if (event.status !== "deleted") {
        // Who moves to another server is deactivated on the one they leave, and what they do there is not heard.
        await (event.active ? askForWaiting : distrustRecords)(tx, event.did);
        return;
      }
      const [gone] = await tx.execute<{ last: string | null }>(sql`
        WITH gone AS (DELETE FROM appview.record WHERE did = ${event.did} RETURNING rev)
        SELECT max(rev) AS last FROM gone`);
      if (gone?.last) await noteDeletion(tx, event.did, gone.last);
    });
  return {
    /**
     * Has the page job look at the main page of `did` at once, also when a try at it is running or it waits for a later
     * one: an event of that account cannot be stored, and what comes after it, a page made private included, waits with
     * Tap. The tries so far still count. The caller spaces its doubts (libs/tap/index-reader.ts), which bounds the looks.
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

    /** The account of `did` is on a server Tap does not listen to: nothing here counts until it is confirmed. */
    async distrust(did: string, limit: Limit): Promise<void> {
      await transactionWithin(db, limit, async (tx) => {
        await tx.execute(holdingRecords(did));
        await distrustRecords(tx, did);
      });
    },

    /** Has `did` compared with its PDS at the next look: something of it could not be stored. */
    askNow: (did: string): Promise<void> => askComparison(db, did, 0),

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
     * How many of `listed`, records the PDS has, the index has not got. One it would refuse is not missing. Ask before
     * `compare`, which may take an account's last row: an account without any is not looked at again.
     */
    async missing(did: string, listed: readonly ListedRecord[], limit: Limit): Promise<number> {
      const asked = listed.filter(({ collection }) => PUBLIC_RECORDS.has(collection));
      // No more than was listed, however much the index has of them.
      const absent = await transactionWithin(db, limit, (tx) =>
        tx.execute<{ at: number }>(sql`
        SELECT k.at::int AS at FROM ${unnested(asked)} WITH ORDINALITY AS k (collection, rkey, at)
        WHERE NOT EXISTS (SELECT 1 FROM appview.record r
          WHERE r.did = ${did} AND r.collection = k.collection AND r.rkey = k.rkey)`),
      );
      return absent.filter(({ at }) => {
        const record = asked[at - 1];
        if (record === undefined) return false;
        const { collection, rkey, cid, value } = record;
        return asIndexed(collection, rkey, { action: "update", cid, value: value as object }).action !== "delete";
      }).length;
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
     * them. Tap never reports some deletes (indigo #1561) nor what it could not check. A row of a type that is not public
     * goes. A state from before what is known, be it the row or the account's last delete, only takes away: what it has
     * not got, and a page that is for more people than it says. It shows nothing and opens nothing, however often it is
     * seen; the member's next write has a later revision and ends that. A row newer than `rev` that was stored lately is
     * left alone (`PUT_BACK_AFTER`). A row that is right is now known to be so at `rev`, so a late write from in between does
     * not replace it. A record missing here is not added: a delete Tap reported since
     * `rev` may be its own.
     * One that waits to be confirmed is settled as anywhere else, by `asked`: what was due for the account before its PDS
     * was read, undefined for nothing. Of what came in since, this comparison says nothing.
     * Each transaction takes some of the rows, and each change is right by itself. Once `limit` is reached this throws,
     * a wait for a connection or for someone else's lock included, and the next comparison does the rest.
     */
    async compare(
      did: string,
      rev: string,
      collections: readonly string[],
      listed: readonly ListedRecord[],
      limit: Limit,
      asked?: string,
    ): Promise<{ readonly removed: number; readonly corrected: number }> {
      const there = new Map(listed.map((record) => [`${record.collection}/${record.rkey}`, record]));
      const done = { removed: 0, corrected: 0 };
      /** Compares the next rows after `after` in one transaction; the last of them, or undefined at the end. */
      const some = async (after: RecordKey | undefined): Promise<RecordKey | undefined> => {
        const changed = { removed: 0, corrected: 0 };
        const last = await transactionWithin(db, limit, async (tx) => {
          await tx.execute(holdingRecords(did));
          await within(limit, tx);
          const rows = await tx
            .select({
              collection: appviewRecord.collection,
              rkey: appviewRecord.rkey,
              rev: appviewRecord.rev,
              cid: appviewRecord.cid,
              unconfirmed: appviewRecord.unconfirmed,
              later: sql<boolean>`${appviewRecord.rev} > ${rev}`,
              deletedLater: sql<boolean>`EXISTS (SELECT 1 FROM appview.deletion x WHERE x.did = ${did} AND x.rev > ${rev})`,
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
          const right: RecordKey[] = [];
          for (const row of rows) {
            const { collection, rkey, cid } = row;
            const now = there.get(`${collection}/${rkey}`);
            const main = isMainPage(collection, rkey);
            if (row.unconfirmed && !row.later) {
              await within(limit, tx);
              const settled = await settleUnconfirmed(tx, did, asked, row, { cid: now?.cid, rev });
              if (settled === "stale") continue;
              if (settled === "removed") {
                changed.removed += 1;
                if (main) await pageChanged(tx, did, limit);
                continue;
              }
            } else if (row.later || row.deletedLater) {
              // A page that is not there would read as public, so that takes nothing away.
              const takesAway = main
                ? now !== undefined && !row.unconfirmed && (await narrowsPage(tx, did, now.value, limit))
                : now === undefined || !PUBLIC_RECORDS.has(collection);
              if (!takesAway) continue;
            }
            // A card that is confirmed or put right here was not seen being written: the page job asks about one that was
            // closed. It looks after this is stored, whether or not a look is under way.
            if (collection === CARD_COLLECTION && now !== undefined && (row.unconfirmed || now.cid !== cid))
              await pageChanged(tx, did, limit);
            if (now?.cid === cid && PUBLIC_RECORDS.has(collection)) {
              right.push({ collection, rkey });
              continue;
            }
            const write =
              now === undefined
                ? ({ action: "delete" } as const)
                : asIndexed(collection, rkey, { action: "update", cid: now.cid, value: now.value as object });
            // The later of the two, so that what comes late from in between stays older.
            const known = row.later ? row.rev : rev;
            const event = { did, collection, rkey, rev: known, write };
            await (main ? writeMainPage : writeRecord)(tx, event, limit, true);
            if (write.action === "delete") await noteDeletion(tx, did, known);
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
