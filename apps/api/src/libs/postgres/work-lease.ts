// Leases: one piece of work at a time on one thing, in every replica, for work that waits on other servers. A lease is a
// row in `app.work_lease` with an end by Postgres's clock, renewed while the work runs, so no connection is held
// meanwhile. Two rules keep it safe: only a clear answer from Postgres that came in time counts, and a finished row stays
// for a while. A lease cannot call back a request that has left, so what the work writes elsewhere keeps its own guard.
import { compile, createDb, type Db, type Tx } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import {
  type HoldLock,
  LockNamespace,
  lockOn,
  type LockPool,
  milliseconds,
  namespaceName,
  queuesFor,
  takePlace,
} from "./lock.ts";
import { isBusy } from "../../shared/busy.ts";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

/**
 * `lease.busy`: the wait is over; `lease.unavailable`: Postgres gave no clear answer in time. In both the work has not run
 * and never will. `lease.lost` and `lease.over` are why the work's signal aborts: the lease went, or its time is over.
 */
export type LeaseErrorCode = "lease.busy" | "lease.unavailable" | "lease.lost" | "lease.over";

export class LeaseError extends Error {
  readonly code: LeaseErrorCode;

  constructor(code: LeaseErrorCode, options: { cause?: unknown } = {}) {
    super(code, options);
    this.name = "LeaseError";
    this.code = code;
  }
}

export type Lease = {
  /** Aborts, with a `LeaseError` as its reason, once the lease is lost or its total time is over. */
  readonly signal: AbortSignal;
  /** Asks Postgres, and on a yes the lease starts anew: for right before each write to another server. */
  readonly stillHeld: () => Promise<boolean>;
  /**
   * Runs `write` in a transaction of `pool` that first checks the lease and keeps its row from changing hands until the
   * commit, so a write from a holder that slept never lands after the next one's. Throws `lease.lost`, with nothing
   * written, when the lease is no longer this holder's. For writes to this database only: nothing in it may wait on
   * another server, as whoever asks for the lease waits too.
   */
  readonly within: <T>(pool: Pool, write: (tx: Pool) => Promise<T>) => Promise<T>;
};

export type LeaseTimes = { readonly waitMs?: number; readonly leaseMs?: number; readonly totalMs?: number };

/** For a job, which nobody is waiting on: it outwaits the lease that a killed process left behind. */
export const JOB_WAIT_MS = 20_000;

type Claim = {
  readonly pool: Pool;
  readonly db: Db;
  readonly namespace: LockNamespace;
  readonly key: string;
  readonly holder: string;
  readonly leaseMs: number;
  /** How long Postgres has to answer: with a renewal each third of the lease, a loss is known before the lease ends. */
  readonly answerMs: number;
};

const MAX_ANSWER_MS = 2_000;
const FIRST_PAUSE_MS = 20;
const LAST_PAUSE_MS = 250;
const LINE_MS = 1_000;
const BATCH = 1_000;
const MAX_BATCHES = 20;

/**
 * Runs `work` while no other `withLease` on (`namespace`, `key`) runs, here or in another replica. Waits at most `waitMs`
 * for its turn. The lease lasts `leaseMs` at a time and is renewed for `totalMs`; work that goes on after its signal
 * aborted may overlap with the next. Once `work` has started, its own outcome is the outcome.
 */
export async function withLease<T>(
  { pool, log }: LockPool,
  namespace: LockNamespace,
  key: string,
  work: (lease: Lease) => Promise<T>,
  options: LeaseTimes = {},
): Promise<T> {
  const until = performance.now() + milliseconds(options.waitMs ?? 5_000);
  const leaseMs = milliseconds(options.leaseMs ?? 15_000);
  const totalMs = milliseconds(options.totalMs ?? 60_000);
  const answerMs = Math.min(MAX_ANSWER_MS, Math.floor(leaseMs / 3));
  const claim: Claim = { pool, db: createDb(pool), namespace, key, holder: crypto.randomUUID(), leaseMs, answerMs };

  const { line, endTurn } = await takeTurn(pool, `${namespace}:${key}`, until);
  try {
    const generation = await take(claim, until);
    line.since ??= performance.now();
    const ended = new AbortController();
    let done = false;
    const end = (why: "lost" | "over") => {
      if (done || ended.signal.aborted) return;
      log.warn("lease.lost", { kind: namespaceName(namespace), reason: why });
      ended.abort(new LeaseError(`lease.${why}`));
      // The work may never end; the next here still has to get the lease from Postgres.
      endTurn();
    };
    const stillHeld = async () => {
      if (done || ended.signal.aborted) return false;
      const renewed = await send(pool, () => renew(claim, generation), answerMs).then(
        (rows) => rows.length === 1,
        () => false,
      );
      if (!renewed) end("lost");
      return !done && !ended.signal.aborted;
    };
    const within: Lease["within"] = async (database, write) => {
      if (done || ended.signal.aborted) throw new LeaseError("lease.lost");
      return database.begin(async (tx) => {
        const [own] = await holds(createDb(tx), claim, generation);
        if (own === undefined) throw new LeaseError("lease.lost");
        return write(tx);
      });
    };
    const renewal = setInterval(() => void stillHeld(), Math.floor(leaseMs / 3));
    const total = setTimeout(() => end("over"), totalMs);
    try {
      return await work({ signal: ended.signal, stillHeld, within });
    } finally {
      done = true;
      clearInterval(renewal);
      clearTimeout(total);
      // A lease that could not be given back ends by itself.
      // ast-grep-ignore: no-silent-catch
      await send(pool, () => finish(claim), answerMs).catch(() => undefined);
    }
  } finally {
    endTurn();
  }
}

/** `withLease` for one kind of work. A lease whose total time is over counts as lost. */
export const leaseOn =
  (lock: LockPool, namespace: LockNamespace, times: LeaseTimes = {}): HoldLock =>
  (key, work, onLost) =>
    withLease(
      lock,
      namespace,
      key,
      ({ signal, stillHeld }) => {
        if (onLost !== undefined) signal.addEventListener("abort", onLost, { once: true });
        return work(stillHeld);
      },
      times,
    );

/** The OAuth client's `requestLock` (the library's `RuntimeLock`), whose work can also ask whether it still has its turn. */
export function createRequestLock(lock: LockPool, times: LeaseTimes = {}) {
  // Another replica waits this long for a renewal under way (docs/libs.md, "Sign-in lock").
  const hold = leaseOn(lock, LockNamespace.oauth, { waitMs: 10_000, ...times });
  return <T>(
    name: string,
    fn: (stillHeld: () => Promise<boolean>) => T | PromiseLike<T>,
    onLost?: () => void,
  ): Promise<T> => hold(name, async (stillHeld) => fn(stillHeld), onLost);
}

/** A sign-in, a sign-out, or an account's deletion with the member's records on their PDS. */
const ENDING_MS = 5 * 60_000;

/**
 * What a sign-in and whatever ends a grant hold for all of it. They exclude each other by a lock that a paused process
 * keeps (`turns`): a deletion that woke late would otherwise end what a member who is back has made since. The lease
 * inside it keeps renewals out.
 */
export function createSignInTurn(turns: LockPool, leases: LockPool) {
  const turn = lockOn(turns, LockNamespace.signIn);
  const noRenewals = createRequestLock(leases, { totalMs: ENDING_MS });
  return <T>(
    name: string,
    fn: (stillHeld: () => Promise<boolean>) => T | PromiseLike<T>,
    onLost?: () => void,
  ): Promise<T> =>
    turn(
      name,
      (turnHeld) => noRenewals(name, (held) => fn(async () => (await turnHeld()) && (await held())), onLost),
      onLost,
    );
}

/** A process's work on one thing, one after the other: when the last of it ends, and since when it kept others out. */
type Line = { last: Promise<void>; since: number | undefined };
const linesOf = new WeakMap<Pool, Map<string, Line>>();

/**
 * Waits behind this process's earlier work on `name`, so that only the first in line asks Postgres. A line that has gone
 * on for a second pauses once for as long as another replica may pause between two tries, or that one would never get in.
 */
async function takeTurn(pool: Pool, name: string, until: number): Promise<{ line: Line; endTurn: () => void }> {
  const lines = linesOf.get(pool) ?? new Map<string, Line>();
  linesOf.set(pool, lines);
  const line = lines.get(name) ?? { last: Promise.resolve(), since: undefined };
  lines.set(name, line);
  const before = line.last;
  const turn = Promise.withResolvers<void>();
  const last = before.then(() => turn.promise);
  line.last = last;
  void last.then(() => {
    if (line.last === last) lines.delete(name);
  });
  try {
    await inTime(before, until - performance.now());
  } catch {
    turn.resolve();
    throw new LeaseError("lease.busy");
  }
  if (line.since !== undefined && performance.now() - line.since > LINE_MS) {
    line.since = undefined;
    await Bun.sleep(LAST_PAUSE_MS);
  }
  return { line, endTurn: turn.resolve };
}

/** Asks for the lease until it is free, and returns its generation. */
async function take(claim: Claim, until: number): Promise<string> {
  for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LAST_PAUSE_MS)) {
    // Whole milliseconds, since a timer drops the rest and would say the wait is over before it is.
    const left = Math.ceil(until - performance.now());
    if (left <= 0) throw new LeaseError("lease.busy");
    // A question without a clear answer may have taken the lease all the same, or still do so.
    const giveBack = () => send(claim.pool, () => finish(claim), claim.leaseMs);
    try {
      const [row] = await send(claim.pool, () => ask(claim), Math.min(claim.answerMs, left), giveBack);
      if (row !== undefined) return row.generation;
    } catch (cause) {
      // It waited behind other work for a connection and was never sent, so it asks again while there is time.
      if (isBusy(cause)) continue;
      throw new LeaseError(performance.now() < until ? "lease.unavailable" : "lease.busy", { cause });
    }
    await Bun.sleep(Math.min(pause * (0.5 + Math.random() / 2), left));
  }
}

/** One row when the lease was free. `DEFAULT` draws the generation once the row is locked, so later holders have higher ones. */
const ask = ({ db, namespace, key, holder, leaseMs }: Claim) =>
  db.execute<{ generation: string }>(sql`
  INSERT INTO app.work_lease AS held (namespace, key, holder, expires_at)
  VALUES (${namespace}::int4, ${key}, ${holder}::uuid, clock_timestamp() + ${leaseMs} * interval '1 millisecond')
  ON CONFLICT (namespace, key) DO UPDATE
    SET holder = EXCLUDED.holder, generation = DEFAULT,
        expires_at = clock_timestamp() + ${leaseMs} * interval '1 millisecond'
    WHERE held.expires_at <= clock_timestamp()
  RETURNING generation`);

/** One row when the lease was still this holder's; one that has ended stays ended. */
const renew = ({ db, namespace, key, holder, leaseMs }: Claim, generation: string) =>
  db.execute(sql`
  UPDATE app.work_lease SET expires_at = clock_timestamp() + ${leaseMs} * interval '1 millisecond'
  WHERE namespace = ${namespace}::int4 AND key = ${key} AND holder = ${holder}::uuid
    AND generation = ${generation}::int8 AND expires_at > clock_timestamp()
  RETURNING 1`);

/** One row, locked for `tx`, when the lease is still this holder's. A renewal waits for the lock as another holder does. */
const holds = (tx: Db | Tx, { namespace, key, holder }: Claim, generation: string) =>
  tx.execute(sql`
  SELECT 1 FROM app.work_lease
  WHERE namespace = ${namespace}::int4 AND key = ${key} AND holder = ${holder}::uuid
    AND generation = ${generation}::int8 AND expires_at > clock_timestamp()
  FOR SHARE`);

/** Ends the lease if it is still this holder's. Its row stays, for `sweepLeases`. */
const finish = ({ db, namespace, key, holder }: Claim) =>
  db.execute(sql`
  UPDATE app.work_lease SET expires_at = clock_timestamp()
  WHERE namespace = ${namespace}::int4 AND key = ${key} AND holder = ${holder}::uuid
    AND expires_at > clock_timestamp()`);

/**
 * Deletes the rows nobody has used for an hour, at most `BATCH * MAX_BATCHES` in one run, and counts them. Not sooner:
 * an `ask` already under way has drawn its number for a new row, and would then come after a holder with a higher one.
 * Postgres cancels this role's statements after 2 seconds.
 */
export async function sweepLeases(pool: Pool, signal?: AbortSignal): Promise<number> {
  const db = createDb(pool);
  let swept = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    // statement_timestamp() stands still during the statement, so the index finds where the old rows end.
    const { count } = await untilAbort(
      compile<unknown[] & { count: number }>(
        pool,
        db.execute(sql`
        WITH old AS (
          SELECT namespace, key FROM app.work_lease WHERE expires_at < statement_timestamp() - interval '1 hour'
          ORDER BY expires_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
        DELETE FROM app.work_lease AS row USING old WHERE row.namespace = old.namespace AND row.key = old.key`),
      ),
      signal,
    );
    swept += count;
    if (count < BATCH) break;
  }
  return swept;
}

/**
 * What Postgres answers to `query` within `ms`, the wait for one of the pool's connections included. Bun.sql would queue
 * it without end and run it however late, so one whose time ends in that wait is never sent. One that was sent keeps its
 * place until it settles, and then `unheard` runs if its answer came too late or was a failure.
 */
async function send<T>(
  pool: Pool,
  query: () => PromiseLike<T>,
  ms: number,
  unheard?: () => Promise<unknown>,
): Promise<T> {
  const until = performance.now() + ms;
  const leave = await takePlace(queuesFor(pool).connections, ms);
  const left = Math.ceil(until - performance.now());
  if (left <= 0) {
    leave();
    throw new Error("no connection in time");
  }
  const answer = Promise.resolve(query());
  void answer.then(leave, leave);
  try {
    return await inTime(answer, left);
  } catch (error) {
    // A lease nobody could give back ends by itself.
    // ast-grep-ignore: no-silent-catch
    if (unheard !== undefined) void answer.then(unheard, unheard).catch(() => undefined);
    throw error;
  }
}

/** What `answer` gives within `ms`. A later one is thrown away, also when this process was too busy to hear it in time. */
async function inTime<T>(answer: PromiseLike<T>, ms: number): Promise<T> {
  const asked = performance.now();
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error("no answer in time")), ms);
  try {
    const value = await Promise.race([answer, late.promise]);
    if (performance.now() - asked >= ms) throw new Error("answer came late");
    return value;
  } finally {
    clearTimeout(timer);
  }
}
