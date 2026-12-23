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

const EVENTS = {
  store_failed: "index.store_failed",
  event_refused: "index.event_refused",
  channel_open: "index.channel_open",
  channel_silent: "index.channel_silent",
  channel_closed: "index.channel_closed",
} as const;
/** What Tap was away this long may have missed for good, so the index is compared once it is back. */
const AWAY_MS = 60_000;
/** An account whose repo Tap reads again is compared once nothing more of it came for this long. */
const REREAD_QUIET_MS = 30_000;
/** How often the wait between two looks at an account whose event keeps failing doubles: from 30 seconds to 64 minutes. */
const STUCK_DOUBLINGS = 7;
/** How often the reader looks for members who deleted their account or came back since. */
const LEFT_EVERY_MS = 30_000;
/** For how long at least a member who is back is asked after. Tap gives no limit for a removal given up here. */
const RETURN_WATCHED_MS = 10 * 60_000;
/** How long one round of asking after them lasts, so that removals and returns get their turn. */
const RETURN_CHECK_MS = 10_000;
/** How long Tap has to say how much it holds: less than the second a health answer waits for all its counts. */
const WAITING_WITHIN_MS = 500;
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
  /** The index may differ from this account's repo: Tap read it whole again, or an event of it could not be stored. */
  readonly onReread?: (did: string) => void;
  /** How long one wait for the lock lasts before the next. */
  readonly waitMs?: number;
  readonly pingMs?: number;
  readonly rereadQuietMs?: number;
  readonly leftEveryMs?: number;
  readonly returnWatchedMs?: number;
  readonly returnCheckMs?: number;
  readonly waitingWithinMs?: number;
};

export function createIndexReader(options: IndexReaderOptions) {
  const { log, pool, lockPool, beat, waitMs = 10_000, rereadQuietMs = REREAD_QUIET_MS } = options;
  const writer = createIndexWriter(pool);
  // Tap sends an event that was not stored again and again, for each account that has one.
  const warn = warnSparingly(log);
  const authorization = `Basic ${btoa(`admin:${options.password}`)}`;
  const left = createLeftRepos(pool);
  const repos = createTapRepos({ guard: options.guard, url: options.url, authorization });
  let reading = false;
  /** When Tap last answered this process, while it reads. */
  let answered = performance.now();
  /** Accounts to compare, and since when nothing more came for them. */
  const rereads = new Map<string, number>();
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
    const { follows, whole, records } = await repos.state(member.did, signal);
    if (!follows) await left.lost([member]);
    else if (whole && member.long && (member.seen || records === 0)) await left.followed([member]);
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
    else account.waitMs = rereadQuietMs;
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
          const account = stuck.get(event.did) ?? { failedAt: undefined, waitMs: rereadQuietMs };
          account.failedAt ??= performance.now();
          stuck.set(event.did, account);
          throw error;
        }
        if (failing.delete(event.id)) storedAtLast(event.did);
        if (event.type === "record" && event.reread === true) rereads.set(event.did, performance.now());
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
      for (const [did, at] of rereads) {
        if (now - at < rereadQuietMs) continue;
        rereads.delete(did);
        options.onReread?.(did);
      }
      for (const [did, account] of stuck) {
        if (account.failedAt === undefined || now - account.failedAt < account.waitMs) continue;
        account.failedAt = undefined;
        account.waitMs = Math.min(account.waitMs * 2, rereadQuietMs * 2 ** STUCK_DOUBLINGS);
        options.onReread?.(did);
        // The page is looked at even where nothing compares the account: in the process of its own, or with no answer.
        writer.doubt(did).catch((error: unknown) => failed(signal, error));
      }
    }, rereadQuietMs / 4);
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
      reads.abort();
      await telling;
      // The next reader's comparison of everyone covers them.
      rereads.clear();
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
    // The health answer leaves the number out; how long Tap has been silent is told beside it.
    // ast-grep-ignore: no-silent-catch
    return repos.waiting(AbortSignal.timeout(options.waitingWithinMs ?? WAITING_WITHIN_MS)).catch(() => undefined);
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
    /** For the health answer: whether this process reads, how long Tap has been silent, what cannot be stored and what waits. */
    counts: async (): Promise<Record<string, number>> => {
      const behind = await waiting();
      return {
        indexReader: Number(reading),
        indexSilentS: silentS(),
        indexFailing: failing.size,
        ...(behind === undefined ? {} : { indexWaiting: behind }),
      };
    },
  };
}
