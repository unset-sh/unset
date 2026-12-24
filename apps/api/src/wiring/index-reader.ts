// The one reader of Tap's channel, which writes members' public records into the index. Any number of processes may run
// one: a lock in Postgres lets a single one read, and the next takes over once that one stops or its connection ends.
// The API (public-index.ts) and the process src/indexer.ts take the same lock, so they never read side by side.
import type { NetGuard } from "../libs/egress/index.ts";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { LockError, LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { type Added, createLeftRepos } from "../libs/postgres/left-repos.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { type ConsumeLog, consume, type Store } from "../libs/tap/consume.ts";
import { createTapRepos } from "../libs/tap/repos.ts";
import { type Logger, warnSparingly } from "../shared/log/index.ts";
import { createBacklog } from "./index-backlog.ts";

const EVENTS = {
  store_failed: "index.store_failed",
  event_refused: "index.event_refused",
  channel_open: "index.channel_open",
  channel_silent: "index.channel_silent",
  channel_closed: "index.channel_closed",
} as const;
/** What Tap was away this long may have missed for good, so the index is compared once it is back. */
const AWAY_MS = 60_000;
/** An account is compared this long after an event of it could not be stored, or after Tap began to read its repo again. */
const QUIET_MS = 30_000;
/** How often the wait between two looks at an account whose event keeps failing doubles: from 30 seconds to 8 minutes. */
const STUCK_DOUBLINGS = 4;
/** How often the reader looks for members who deleted their account or came back since. */
const LEFT_EVERY_MS = 30_000;
/** For how long at least a member who is back is asked after. Tap gives no limit for a removal given up here. */
const RETURN_WATCHED_MS = 10 * 60_000;
/** How long one round of asking after them lasts, so that removals and returns get their turn. */
const RETURN_CHECK_MS = 10_000;
/** How long Tap has to say how much it holds: less than the second a health answer waits for all its counts. */
const WAITING_WITHIN_MS = 500;
/** How often the reader counts what waits by itself, so that how long it has waited depends on nobody asking. */
const COUNT_EVERY_MS = 60_000;
/** Repos named to Tap in one request. */
const LEFT_BATCH = 100;

export type IndexReaderOptions = {
  readonly log: Logger;
  readonly pool: Pool;
  /** The connection the lock is held on, and nothing else. */
  readonly lockPool: Pool;
  /** What reaches Tap's admin routes. */
  readonly guard: NetGuard;
  readonly url: URL;
  readonly password: string;
  /** Called while this process reads and Tap answers, and while another one reads. */
  readonly beat?: () => void;
  /** Tap may have missed something about anyone: it was away, or another process read before this one. */
  readonly onReturn?: () => void;
  /** How long one wait for the lock lasts before the next. */
  readonly waitMs?: number;
  readonly pingMs?: number;
  readonly quietMs?: number;
  readonly leftEveryMs?: number;
  readonly returnWatchedMs?: number;
  readonly returnCheckMs?: number;
  readonly waitingWithinMs?: number;
  readonly countEveryMs?: number;
};

export function createIndexReader(options: IndexReaderOptions) {
  const { log, pool, lockPool, beat, waitMs = 10_000, quietMs = QUIET_MS } = options;
  const writer = createIndexWriter(pool, { quietMs });
  // Tap sends an event that was not stored again and again, for each account that has one.
  const warn = warnSparingly(log);
  const authorization = `Basic ${btoa(`admin:${options.password}`)}`;
  const left = createLeftRepos(pool);
  const repos = createTapRepos({ guard: options.guard, url: options.url, authorization });
  let reading = false;
  /** When Tap last answered this process, while it reads. */
  let answered = performance.now();
  /** Whether what waits becomes fewer, since this process began to read. */
  let backlog = createBacklog();
  /**
   * Accounts with an event that could not be stored: since when one failed after the last look at them, and how long the
   * next look waits from then. The wait is kept here, since a page found right leaves the page job's queue with its tries.
   */
  const stuck = new Map<string, { failedAt: number | undefined; waitMs: number }>();
  /** Events Tap sent that could not be stored, until they are. */
  const failing = new Set<number>();
  /** The last member `checkBack` looked at, while there are more after them. */
  let checkedTo = "";

  const heard = () => {
    answered = performance.now();
    beat?.();
  };

  /** Has Tap forget the repos of members who deleted their account. */
  async function forgetLeft(signal: AbortSignal): Promise<void> {
    const leaving = await left.leaving(LEFT_BATCH);
    if (leaving.dids.length === 0) return;
    await repos.remove(leaving.dids, signal);
    await left.removed(leaving);
    log.info("index.repos_removed", { count: leaving.dids.length });
  }

  /** Has Tap read the repos of members who are back from the start. */
  async function followBack(signal: AbortSignal): Promise<void> {
    const back = await left.returning(LEFT_BATCH);
    if (back.length === 0) return;
    const dids = back.map(({ did }) => did);
    // Removed first: Tap leaves a repo it holds as it is, and what it sent of this one was not stored.
    await repos.remove(dids, signal);
    await left.adding(back);
    await repos.add(dids, signal);
    log.info("index.repos_added", { count: back.length });
  }

  /**
   * Looks whether Tap does follow members who are back. A removal it was too slow to answer may happen after they were
   * added, so they are added again when it does not. Nobody is let go before Tap has read their whole repo, something of
   * it, and says up to which revision, something of
   * it has come in here and ten minutes have gone by. A removal even later goes unnoticed until the member's next write.
   */
  async function checkBack(signal: AbortSignal): Promise<void> {
    const round = AbortSignal.any([signal, AbortSignal.timeout(options.returnCheckMs ?? RETURN_CHECK_MS)]);
    const added = await left.added(checkedTo, LEFT_BATCH, options.returnWatchedMs ?? RETURN_WATCHED_MS);
    for (const member of added) {
      // Passed over whatever the answer, so that one Tap cannot answer for holds up nobody behind them.
      checkedTo = member.did;
      await check(member, round).catch((error: unknown) => failed(signal, error));
      if (round.aborted) return;
    }
    if (added.length < LEFT_BATCH) checkedTo = "";
  }

  async function check(member: Added, signal: AbortSignal): Promise<void> {
    const { follows, whole, records, rev } = await repos.state(member.did, signal);
    if (!follows) await left.lost([member]);
    else if (whole && rev !== undefined && member.long && (member.seen || records === 0))
      await left.followed(member, rev);
  }

  function failed(signal: AbortSignal, error: unknown): void {
    if (!signal.aborted) log.warn("index.repos_failed", { kind: error instanceof Error ? error.name : typeof error });
  }

  /** All three again and again until `signal`. What Tap or Postgres fails is tried the next time, and holds up no other. */
  async function keepTelling(signal: AbortSignal): Promise<void> {
    const ended = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    while (!signal.aborted) {
      for (const tell of [forgetLeft, checkBack, followBack])
        await tell(signal).catch((error: unknown) => failed(signal, error));
      await Promise.race([Bun.sleep(options.leftEveryMs ?? LEFT_EVERY_MS), ended]);
    }
  }

  /** An event of `did` that had failed is stored: the next failure is looked at soon again. A look still owed is kept. */
  function storedAtLast(did: string): void {
    const account = stuck.get(did);
    if (account?.failedAt === undefined) stuck.delete(did);
    else account.waitMs = quietMs;
  }

  /** Reads until `signal` or the lock is lost. */
  async function read(held: () => Promise<boolean>, signal: AbortSignal): Promise<void> {
    let first = true;
    const { apply } = await writer.takeTurn(held);
    log.info("index.reader_on");
    const store: Store = {
      async apply(event) {
        // Ends the reading at once when the lock is gone. That nothing is stored then is up to the write itself.
        if (!(await held())) throw new Error("another process reads the channel");
        try {
          await apply(event);
          await left.seen(event.did);
        } catch (error) {
          failing.add(event.id);
          // Tap holds back what comes after it for this account, a page made private included, so its PDS is asked. The
          // first failure counts: Tap may send the event again sooner than any quiet time ends.
          const account = stuck.get(event.did) ?? { failedAt: undefined, waitMs: quietMs };
          account.failedAt ??= performance.now();
          stuck.set(event.did, account);
          throw error;
        }
        if (failing.delete(event.id)) storedAtLast(event.did);
      },
    };
    const said: ConsumeLog = (event, fields = {}) => {
      if (event === "channel_open") {
        if (first || performance.now() - answered >= AWAY_MS) options.onReturn?.();
        first = false;
      }
      if (event === "channel_open" || event === "channel_closed") log.info(EVENTS[event], fields);
      else warn(EVENTS[event], fields);
    };
    const flush = setInterval(() => {
      const now = performance.now();
      for (const [did, account] of stuck) {
        if (account.failedAt === undefined || now - account.failedAt < account.waitMs) continue;
        const { failedAt } = account;
        account.failedAt = undefined;
        account.waitMs = Math.min(account.waitMs * 2, quietMs * 2 ** STUCK_DOUBLINGS);
        // The page is looked at even where nothing compares the account: in the process of its own, or with no answer.
        Promise.all([writer.askNow(did), writer.doubt(did)]).catch((error: unknown) => {
          failed(signal, error);
          // Still owed: Postgres did not take it, nor the event.
          account.failedAt ??= failedAt;
          stuck.set(did, account);
        });
      }
    }, quietMs / 4);
    const counting = setInterval(() => void waiting(), options.countEveryMs ?? COUNT_EVERY_MS);
    const reads = new AbortController();
    const telling = keepTelling(AbortSignal.any([signal, reads.signal]));
    try {
      await consume({
        url: options.url,
        store,
        log: said,
        authorization,
        signal,
        beat: heard,
        ...(options.pingMs === undefined ? {} : { pingMs: options.pingMs }),
      });
    } finally {
      clearInterval(flush);
      clearInterval(counting);
      reads.abort();
      await telling;
      // Tap sends the next reader what was not stored.
      stuck.clear();
      failing.clear();
    }
  }

  /** One wait for the lock and, once held, the reading; ends when either does. */
  async function turn(stop: AbortSignal): Promise<void> {
    const lost = new AbortController();
    try {
      await withAdvisoryLock(
        { pool: lockPool, log },
        LockNamespace.indexReader,
        "tap",
        async (held) => {
          if (stop.aborted) return;
          answered = performance.now();
          backlog = createBacklog();
          reading = true;
          try {
            await read(held, AbortSignal.any([stop, lost.signal]));
          } finally {
            reading = false;
            log.info("index.reader_off");
          }
        },
        { waitMs, endless: true, onLost: () => lost.abort() },
      );
    } catch (error) {
      if (stop.aborted) return;
      // Another process holds the lock.
      if (error instanceof LockError && error.code === "lock.timeout") return beat?.();
      log.warn("index.reader_failed", { kind: error instanceof Error ? error.name : typeof error });
      await Bun.sleep(1_000);
    }
  }

  /** How many events Tap holds that the index has not, or `undefined` while another process reads or Tap does not say. */
  const waiting = async (): Promise<number | undefined> => {
    if (!reading) return undefined;
    const within = AbortSignal.timeout(options.waitingWithinMs ?? WAITING_WITHIN_MS);
    // The health answer leaves the number out; how long Tap has been silent, and what waits has not become fewer, is
    // told beside it.
    // ast-grep-ignore: no-silent-catch
    const count = await repos.waiting(within).catch(() => undefined);
    backlog.counted(count);
    return count;
  };
  /** For how many seconds Tap has not answered this process, or 0 while another reads. */
  const silentS = () => (reading ? Math.floor((performance.now() - answered) / 1000) : 0);

  return {
    /** Reads when it is this process's turn, until `stop` aborts and the event in hand is stored. */
    async run(stop: AbortSignal): Promise<void> {
      const stopped = new Promise<void>((resolve) => stop.addEventListener("abort", () => resolve(), { once: true }));
      while (!stop.aborted) {
        const current = turn(stop);
        // A wait for the lock need not end first: it reads nothing once it has it.
        await Promise.race([current, stopped]);
        if (reading) await current;
      }
    },
    reading: () => reading,
    /** How many events could not be stored so far. Tap sends each again, and nothing after it for that account. */
    failing: () => failing.size,
    silentS,
    waiting,
    /**
     * For the health answer: whether this process reads, how long Tap has been silent, what cannot be stored, what waits
     * and for how long that has not become fewer.
     */
    counts: async (): Promise<Record<string, number>> => {
      const behind = await waiting();
      return {
        indexReader: Number(reading),
        indexSilentS: silentS(),
        indexFailing: failing.size,
        indexBehindS: reading ? backlog.behindS() : 0,
        ...(behind === undefined ? {} : { indexWaiting: behind }),
      };
    },
  };
}
