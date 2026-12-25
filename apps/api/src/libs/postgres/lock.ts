// The per-key advisory lock: work keyed on one member runs in at most one place at a time across every backend replica.
// It holds a connection for as long as the work runs, and stays held while the process is paused. So it is for work whose
// late writes nothing would refuse; work whose writes are refused when they come late takes a lease, which holds no
// connection (work-lease.ts, docs/decisions/0026). A transaction-level lock on the number `lockNumber` gives the key,
// which Postgres releases when the transaction ends. On Bun.sql each lock is one `sql.begin` transaction on its own
// pool, so waiting on a lock never takes a connection from normal queries.
import { createHash } from "node:crypto";
import { changeTime } from "../../shared/change-time.ts";
import type { Logger } from "../../shared/log/index.ts";
import { type Pool, sqlstateOf } from "./pool.ts";

/** What each lock serialises: the part of its number that keeps kinds of work apart. */
export const LockNamespace = {
  oauth: 1,
  codeAttempts: 2,
  chatIgnore: 3,
  pageAudience: 4,
  graph: 5,
  pluginData: 6,
  /** The whole preferences record, notification settings included (wiring/preferences-record.ts). */
  preferences: 7,
  bookmarks: 8,
  erasure: 9,
  // A deletion takes `deletionRequest`, then the account's turn with sign-ins (`erasure`), then this one. Who holds this
  // one takes neither of the others.
  confirmationMethods: 10,
  pluginInstall: 11,
  deletionRequest: 12,
  /**
   * Taken inside a transaction: shared to write a notice naming a member; alone to delete all of their rows, or to record
   * what they and someone else ended or began (access-ended.ts).
   */
  memberRows: 13,
  /** Held by the one process that reads Tap's channel, for as long as it does (libs/tap/index-reader.ts). */
  indexReader: 15,
  /** Taken inside a transaction, by a browser's nonce: which of its sign-ins is the open one (auth/sign-in-attempts.ts). */
  signInAttempts: 16,
} as const;
export type LockNamespace = (typeof LockNamespace)[keyof typeof LockNamespace];

/**
 * The advisory lock of one key, as the text of a bigint. Postgres locks a number and not a text, and work holds these
 * while a member's own server answers, so nobody may be able to pick a name with another member's number. Its own
 * hashtext gives 32 bits, which takes a `did:web` minutes to match; these are 64 bits of SHA-256. The short locks that
 * SQL takes (`memberRows`, `codeAttempts`) end with their statement's transaction and stay with hashtext, in the space
 * of two int4, which no bigint lock meets.
 */
export function lockNumber(namespace: LockNamespace, key: string): string {
  const digest = createHash("sha256").update(`${namespace}:${key}`).digest();
  return digest.readBigInt64BE(0).toString();
}

/**
 * `lock.unavailable`: Postgres or its driver failed before the lock was held; the cause says how. Work that asks and
 * finds its lock lost before it has written anything says the same (libs/auth/confirmations.ts).
 */
export type LockErrorCode = "lock.timeout" | "lock.unavailable";

export class LockError extends Error {
  readonly code: LockErrorCode;

  constructor(code: LockErrorCode, options: { cause?: unknown } = {}) {
    super(code, options);
    this.name = "LockError";
    this.code = code;
  }
}

/** The lock holders' own pool (LOCK_POOL_MAX connections, counted beside PG_POOL_MAX), and where lock lines go. */
export type LockPool = { readonly pool: Pool; readonly log: Logger };

const LOCK_NOT_AVAILABLE = "55P03";
const QUERY_CANCELED = "57014";

/** What work asks of a pool besides a connection, so that a few slow servers never hold all of them. */
export type Share = {
  /** The servers it waits on, by any name: each has one place at a time. */
  readonly servers: readonly string[];
  /** How many places it leaves free. */
  readonly leaves: number;
};
const WHOLE: Share = { servers: [], leaves: 0 };

/** Places to go on: how many are free, the servers that have one, and who waits, first come first served. */
export type Places = {
  free: number;
  readonly size: number;
  readonly servers: Set<string>;
  readonly waiting: Set<{ readonly share: Share; readonly goOn: () => void }>;
};
export const places = (size: number): Places => ({ free: size, size, servers: new Set(), waiting: new Set() });
/** One lock pool's connections, and a queue for each lock this process holds or waits for. */
type Queues = { readonly connections: Places; readonly locks: Map<string, Places> };
const queuesOf = new WeakMap<Pool, Queues>();

/** The queues of `pool`, one set for everything that waits for one of its connections here. */
export function queuesFor(pool: Pool): Queues {
  const queues = queuesOf.get(pool) ?? {
    connections: places(pool.options.max ?? 1),
    locks: new Map(),
  };
  queuesOf.set(pool, queues);
  return queues;
}

/** Waits at most `left` ms for one of `places` that `share` allows, and returns what gives it back. */
export function takePlace(places: Places, left: number, share: Share = WHOLE): Promise<() => void> {
  // A pool of one has none to leave.
  const allows = (asked: Share) =>
    places.free > Math.min(asked.leaves, places.size - 1) &&
    !asked.servers.some((server) => places.servers.has(server));
  const take = () => {
    places.free -= 1;
    for (const server of share.servers) places.servers.add(server);
  };
  const leave = () => {
    places.free += 1;
    for (const server of share.servers) places.servers.delete(server);
    // One place can let two in: it is free, and its server's turn is.
    for (const next of [...places.waiting]) if (allows(next.share)) next.goOn();
  };
  if (allows(share)) {
    take();
    return Promise.resolve(leave);
  }
  return new Promise((resolve, reject) => {
    const next = {
      share,
      goOn: () => {
        clearTimeout(timer);
        places.waiting.delete(next);
        take();
        resolve(leave);
      },
    };
    const timer = setTimeout(() => {
      places.waiting.delete(next);
      reject(new LockError("lock.timeout"));
    }, left);
    places.waiting.add(next);
  });
}

/**
 * Waits for one of the pool's connections and returns what gives it back. Bun.sql has no limit on that wait: it queues
 * `begin` without end and cannot take it back, so a caller that gave up would still run later. Here nobody asks the
 * pool before a connection is free for them. Work on the same lock waits its turn first, without a connection, so one
 * member's requests never hold more than one of them, however slow their server answers. `queueMs`: the wait for a
 * connection, when it has a time of its own; what it took is given to `waited`. `end`: how long anything may still wait.
 */
async function takeConnection(
  pool: Pool,
  name: string,
  left: () => number,
  end: () => number,
  queueMs?: number,
  waited: (ms: number) => void = () => undefined,
  share?: Share,
): Promise<() => void> {
  const queues = queuesFor(pool);
  const turns = queues.locks.get(name) ?? places(1);
  const leftMs = left();
  queues.locks.set(name, turns);
  const endTurn = await takePlace(turns, leftMs);
  const leave = () => {
    endTurn();
    if (turns.free === 1) queues.locks.delete(name);
  };
  try {
    const asked = performance.now();
    const release = await takePlace(
      queues.connections,
      queueMs === undefined ? left() : Math.min(queueMs, end()),
      share,
    );
    if (queueMs !== undefined) waited(performance.now() - asked);
    return () => {
      release();
      leave();
    };
  } catch (error) {
    leave();
    throw error;
  }
}

type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };

export type LockTimes = {
  readonly waitMs?: number;
  readonly holdMs?: number;
  readonly queueMs?: number;
  readonly share?: Share;
};

/**
 * For work a member waits on, whose connection others may have for as long as their servers take: web gives a request up
 * after 30 seconds.
 */
export const REQUEST_QUEUE_MS = 20_000;

/**
 * Runs `fn` while holding the lock on (`namespace`, `key`) in every replica. Waits at most `waitMs` for the lock and a
 * connection to hold it with (`lock.timeout`); any other failure to take it is `lock.unavailable`. Only then has `fn` not
 * run, and it never starts later: its own errors are thrown as they are. `fn` past `holdMs` is logged, not aborted; the
 * transaction's idle timeout (`holdMs` + 5 s) ends
 * it, which releases the lock. `keepAlive` disables that idle timeout for bounded multi-call operations, and `endless`
 * the log line too, for work that is meant to go on.
 * `queueMs` gives the wait for a connection a time of its own, so that `waitMs` is only what others' work on the same key
 * may take: nobody is told that their own work is in the way when it is other members'. `share` is what it leaves others.
 * Work of a change (shared/change-time.ts) waits for none of this past the end of that change.
 * When the connection or the commit fails once `fn` has started, `fn`'s outcome still
 * stands and `lock.lost` is logged: the lock was released with the transaction either way. `fn` gets `ask`, which asks
 * Postgres over the lock's own connection whether the lock is still held; no answer within `askMs` counts as no.
 */
export async function withAdvisoryLock<T>(
  lock: LockPool,
  namespace: LockNamespace,
  key: string,
  fn: (ask: () => Promise<boolean>) => Promise<T>,
  options: LockTimes & { askMs?: number; keepAlive?: boolean; endless?: boolean; onLost?: () => void } = {},
): Promise<T> {
  const waitMs = milliseconds(options.waitMs ?? 10_000);
  const holdMs = milliseconds(options.holdMs ?? 30_000);
  const askMs = milliseconds(options.askMs ?? 2_000);
  let running: Promise<Outcome<T>> | undefined;
  let lost = false;
  const markLost = () => {
    if (lost) return;
    lost = true;
    options.onLost?.();
  };
  const queueMs = options.queueMs === undefined ? undefined : milliseconds(options.queueMs);
  let until = performance.now() + waitMs;
  const endsAt = changeTime()?.deadlineAt ?? Infinity;
  /** What is left until `at`, which must be something. */
  const leftUntil = (at: number) => {
    const ms = Math.ceil(at - performance.now());
    if (ms <= 0) throw new LockError("lock.timeout");
    return ms;
  };
  /** What is left of the wait. Asked at each step, since a busy process runs its timers late. */
  const left = () => leftUntil(Math.min(until, endsAt));
  const leave = await takeConnection(
    lock.pool,
    `${namespace}:${key}`,
    left,
    () => leftUntil(endsAt),
    queueMs,
    (ms) => (until += ms),
    options.share,
  );
  try {
    left();
    await lock.pool.begin(async (tx) => {
      const leftMs = left();
      // The role's own statement_timeout (2 s on `backend`) would cancel a longer wait first with 57014, so the wait
      // gets what is left of `waitMs` + 1 s, and the role's value comes back once the lock is held. set_config takes bound values.
      await tx`SELECT set_config('lock_timeout', ${`${leftMs}ms`}, true),
                      set_config('idle_in_transaction_session_timeout', ${options.keepAlive || options.endless ? "0" : `${holdMs + 5000}ms`}, true)`;
      const roleTimeout = await tx<{ value: string }[]>`SELECT current_setting('statement_timeout') AS value`;
      await tx`SELECT set_config('statement_timeout', ${`${leftMs + 1000}ms`}, true)`;
      try {
        await tx`SELECT pg_advisory_xact_lock(${lockNumber(namespace, key)}::bigint)`;
      } catch (error) {
        const code = sqlstateOf(error);
        throw code === LOCK_NOT_AVAILABLE || code === QUERY_CANCELED
          ? new LockError("lock.timeout", { cause: error })
          : error;
      }
      await tx`SELECT set_config('statement_timeout', ${String(roleTimeout[0]?.value ?? "0")}, true)`;
      left();
      // Plugin installs and bookmark changes make many bounded calls, so they opt out of the idle timeout: the lock lives until
      // fn finishes or the connection is lost. The watchdog still reports long holds.
      const ask = async (): Promise<boolean> => {
        if (lost) return false;
        const answered = await answeredWithin(tx`SELECT 1`, askMs);
        if (!answered) markLost();
        return answered;
      };
      running = runWatched(lock.log, namespace, () => fn(ask), options.endless ? undefined : holdMs);
      await running;
    });
  } catch (error) {
    // Before `fn` started, nothing ran: the caller gets the failure. After, Bun.sql rejects `begin` as soon as the
    // connection drops, even while `fn` still runs, so `fn` is waited for and its outcome stands. The lock went with
    // the connection, so the line says the lock was lost (never the key, usually a DID).
    if (running === undefined) {
      throw error instanceof LockError ? error : new LockError("lock.unavailable", { cause: error });
    }
    markLost();
    lock.log.warn("lock.lost", { kind: namespaceName(namespace) });
  } finally {
    leave();
  }
  const outcome = await (running as Promise<Outcome<T>>);
  return settle(outcome);
}

/**
 * `withAdvisoryLock` for one kind of work that calls other servers: held until the work ends, however long that takes,
 * or its connection goes. The same shape as a lease (work-lease.ts).
 */
export const lockOn =
  (lock: LockPool, namespace: LockNamespace, times: LockTimes = {}): HoldLock =>
  (key, work, onLost) =>
    withAdvisoryLock(lock, namespace, key, work, {
      ...times,
      keepAlive: true,
      ...(onLost === undefined ? {} : { onLost }),
    });

/** Work that hears of a lost turn by a call, and asks whether it still has it by a function. */
export type HoldLock = <T>(
  key: string,
  work: (stillHeld: () => Promise<boolean>) => Promise<T>,
  onLost?: () => void,
) => Promise<T>;

/** Whether `query` succeeds within `ms`: a connection cut without a word leaves it waiting. */
async function answeredWithin(query: PromiseLike<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const answer = Promise.resolve(query).then(
    () => true,
    () => false,
  );
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Runs `fn` to its outcome, logging `lock.hold_exceeded` once if it is still running at `holdMs`, when given. */
async function runWatched<T>(log: Logger, namespace: LockNamespace, fn: () => Promise<T>, holdMs?: number) {
  const watchdog =
    holdMs === undefined
      ? undefined
      : setTimeout(() => log.warn("lock.hold_exceeded", { kind: namespaceName(namespace), ms: holdMs }), holdMs);
  try {
    return { ok: true, value: await fn() } as const;
  } catch (error) {
    return { ok: false, error } as const;
  } finally {
    clearTimeout(watchdog);
  }
}

function settle<T>(outcome: Outcome<T>): T {
  if (outcome.ok) return outcome.value;
  throw outcome.error;
}

/** The namespace's name for a log line; the key is never logged, since it is usually a DID (SE-7). */
export function namespaceName(namespace: LockNamespace): string {
  return Object.entries(LockNamespace).find(([, value]) => value === namespace)?.[0] ?? "unknown";
}

export function milliseconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 600_000) throw new RangeError("lock: ms out of range");
  return value;
}
