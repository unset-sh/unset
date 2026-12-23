// The one reader of Tap's channel, which writes members' public records into the index. Any number of processes may run
// one: a lock in Postgres lets a single one read, and the next takes over once that one stops or its connection ends.
// The API (public-index.ts) and the process src/indexer.ts take the same lock, so they never read side by side.
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import { LockError, LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { type ConsumeLog, consume, type Store } from "../libs/tap/consume.ts";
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

export type IndexReaderOptions = {
  readonly log: Logger;
  readonly pool: Pool;
  /** The connection the lock is held on, and nothing else. */
  readonly lockPool: Pool;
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
};

export function createIndexReader(options: IndexReaderOptions) {
  const { log, pool, lockPool, beat, waitMs = 10_000, rereadQuietMs = REREAD_QUIET_MS } = options;
  const writer = createIndexWriter(pool);
  // Tap sends an event that was not stored again and again, for each account that has one.
  const warn = warnSparingly(log);
  let reading = false;
  /** When Tap last answered this process, while it reads. */
  let answered = performance.now();
  /** Accounts to compare, and since when nothing more came for them. */
  const rereads = new Map<string, number>();
  /** Accounts with an event that could not be stored since they were last compared, and since when. */
  const stuck = new Map<string, number>();
  /** Events Tap sent that could not be stored, until they are. */
  const failing = new Set<number>();

  const heard = () => {
    answered = performance.now();
    beat?.();
  };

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
        } catch (error) {
          failing.add(event.id);
          // Tap holds back what comes after it for this account, a page made private included, so its PDS is asked. The
          // first failure counts: Tap may send the event again sooner than any quiet time ends.
          if (!stuck.has(event.did)) stuck.set(event.did, performance.now());
          throw error;
        }
        failing.delete(event.id);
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
      for (const since of [rereads, stuck])
        for (const [did, at] of since) {
          if (performance.now() - at < rereadQuietMs) continue;
          since.delete(did);
          options.onReread?.(did);
        }
    }, rereadQuietMs / 4);
    try {
      await consume({
        url: options.url,
        store,
        log: said,
        authorization: `Basic ${btoa(`admin:${options.password}`)}`,
        signal,
        beat: heard,
        ...(options.pingMs === undefined ? {} : { pingMs: options.pingMs }),
      });
    } finally {
      clearInterval(flush);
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
    /** For how many seconds Tap has not answered this process, or 0 while another reads. */
    silentS: () => (reading ? Math.floor((performance.now() - answered) / 1000) : 0),
  };
}
