// Background jobs on BullMQ: its connections, defaults and lifecycle. What a job does stays with its feature. Postgres
// holds what must happen; the queue says "look now" and may lose everything, so a job carries an identifier only and
// `run` reads the current rows. BullMQ needs ioredis: Bun's own client gives up for good after about 30 s of outage.
import { DelayedError, Queue, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import type { Logger } from "../../shared/log/index.ts";
import type { ValkeyOptions } from "./client.ts";

export type Job = {
  /** The job's queue, and its name in the log. */
  readonly name: string;
  /**
   * The work for `id`: safe to repeat, and ends when `signal` aborts (its time is up, the process stops, or another
   * worker took the job over). Runs for one id never overlap while Valkey can be reached. `elsewhere`: this copy of the
   * API cannot do it and another may, as while a new image is rolled out. It then waits, longer each time, for any copy
   * to take it again, and each start counts as one of its `attempts`. `busy`: its turn has not come. It is asked again
   * every BUSY_MS and holds no worker meanwhile, which uses up no attempt until it has waited as long as `elsewhere` may,
   * or was asked for BUSY_AGE times that long ago.
   */
  readonly run: (id: string, signal: AbortSignal) => Promise<void | "elsewhere" | "busy">;
  /**
   * Runs that find what Postgres still holds: each at start, soon after a request was refused or the queue lost its
   * data, and on its `cron` in UTC, whose first field may be seconds. `apartMs`: one asked for sooner than
   * that after the last is dropped, whichever copy of the API asks, as where each run has others' servers asked. Two
   * such runs may overlap when one takes longer.
   */
  readonly sweeps?: readonly { readonly id: string; readonly cron: string; readonly apartMs?: number }[];
  readonly timeoutMs: number;
  /** How many runs, each for another id, one copy of the API has under way at once: one unless given. */
  readonly concurrency?: number;
  /** How often one job may start, a start that killed its process included. */
  readonly attempts?: number;
  /**
   * An id names one delivery, not a thing to look at again: asking for it while it waits, runs or is still kept after
   * it ended changes nothing. How long it is kept has no guaranteed minimum: a job that was done goes after 15 minutes
   * or once KEEP_COMPLETED others are done, one that gave up after a day or once KEEP_FAILED others gave up, and a queue
   * that lost its data has forgotten all. Asked for after that it runs again, as it may after a crash, so an effect that
   * must not repeat is held off in Postgres.
   */
  readonly once?: boolean;
  /**
   * Names what the ids of a `once` job have in common, when one run may do for several. While one of them waits, for
   * another try too, a new one is dropped, as the run to come sees what it is about. Asked for during a run, the newest
   * runs after it.
   */
  readonly alike?: (id: string) => string;
};

export type Jobs = {
  /**
   * Starts working on `job`. `enqueue` asks for a run: call it after the commit. It rejects when the queue did not take
   * the request, which costs only delay where a sweep finds the row. Asking again before the run starts changes
   * nothing; asking during it gives one more run afterwards, unless the job is `once`.
   */
  readonly start: (job: Job) => { readonly enqueue: (id: string) => Promise<void> };
  /**
   * Jobs that used up their attempts in the last day, at most the last 100 of each kind; undefined when the queue does
   * not answer. A later success does not lower it, and work that was asked for again after it gave up can count again.
   */
  readonly exhausted: () => Promise<number | undefined>;
  /**
   * Ends the work: running jobs get their signal and `STOP_WITHIN_MS` to finish. Close the database pools after it.
   * `enqueue` still takes requests, for another copy to do.
   */
  readonly stopWork: () => Promise<void>;
  /** `stopWork`, then leaves the queue. Call it once nothing can ask for a run any more. */
  readonly stop: () => Promise<void>;
};

type Options = {
  readonly valkey: ValkeyOptions;
  readonly log: Logger;
  /** What this app's queue keys start with; a test takes its own. */
  readonly prefix?: string;
  /** How long a worker may be silent before another takes its job over. */
  readonly lockMs?: number;
  /** How often a refused request or a queue that lost its data is looked for, besides at each reconnection. */
  readonly restoreEveryMs?: number;
  /** How long a job that gave up is kept, and `exhausted` counts it. */
  readonly reportMs?: number;
  /** How long a job that was done is kept. */
  readonly keepDoneMs?: number;
  /** How long a job no copy could do yet waits the first time (`Job.run`); twice as long each time after. */
  readonly elsewhereMs?: number;
};

const ATTEMPTS = 5;
const FIRST_RETRY_MS = 1_000;
/** How soon a job whose turn had not come asks again. */
const BUSY_MS = 1_000;
/** How old a job may be and still wait for its turn, in times it may wait: an hour, as it may wait seven and a half minutes. */
const BUSY_AGE = 8;
const KEEP_COMPLETED = 120_000;
const KEEP_FAILED = 100;
const STOP_WITHIN_MS = 5_000;
/** Longer than BullMQ's longest wait for a job (10 s), so only a connection that went silent is cut. */
const SILENT_MS = 15_000;
/** The name of the jobs a scheduler makes. */
const TICK = "tick";

/** `waited`: how many of the job's starts found that its turn had not come; `busySince`: when the first of them did. */
type Data = { readonly id: string; readonly waited?: number; readonly busySince?: number };

/** Every start of a job was by a copy of the API that could not do it. */
class NoCopyCould extends Error {
  override readonly name = "NoCopyCould";
}
/** The job waited for its turn as long as it may. */
class NoTurnCame extends Error {
  override readonly name = "NoTurnCame";
}
/** What ended a run early: this process stops, its time was up, or another worker took it over. `error`: none of them. */
type Reason = "stopping" | "timeout" | "lost" | "error";

const kindOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/**
 * What BullMQ is told of a failure. It stores the message and stack in Valkey, and a database error can hold row data,
 * so this has the class and phase only.
 */
class JobFailure extends Error {
  readonly kind: string;
  readonly reason: Reason;
  /** `last`: the job has no attempt left. BullMQ tries no error of this name again (Job.shouldRetryJob, 6.9.0). */
  constructor(phase: "run" | "schedule", error: unknown, reason: Reason, last: boolean) {
    const kind = kindOf(error);
    super(`${phase}: ${kind}`);
    this.name = last ? "UnrecoverableError" : "JobFailure";
    this.stack = "";
    this.kind = kind;
    this.reason = reason;
  }
}

export function createJobs(options: Options): Jobs {
  const {
    valkey,
    log,
    prefix = "bull",
    lockMs = 30_000,
    restoreEveryMs = 60_000,
    reportMs = 24 * 60 * 60_000,
    keepDoneMs = 15 * 60_000,
    // Four waits come to seven and a half minutes: longer than a rollout, whose copies are ready within one each.
    elsewhereMs = 30_000,
  } = options;
  const connect = (options: object) =>
    new Redis(valkey.url, {
      ...(valkey.password === undefined ? {} : { password: valkey.password }),
      ...(valkey.username === undefined ? {} : { username: valkey.username }),
      ...(valkey.ca === undefined ? {} : { tls: { ca: valkey.ca } }),
      maxRetriesPerRequest: null,
      retryStrategy: (times) => Math.min(times * 500, 5_000),
      socketTimeout: SILENT_MS,
      ...options,
    });
  // Fails at once or within the timeout, so a request never waits for the queue. Each worker copies the other one,
  // which holds a finished job's answer until Valkey is back.
  const producer = connect({
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    commandTimeout: valkey.timeoutMs,
  });
  const consumer = connect({});
  const stopping = new AbortController();
  const queues: Queue<Data>[] = [];
  const workers: Worker<Data>[] = [];
  const restores: (() => Promise<void>)[] = [];
  const cleans: (() => Promise<void>)[] = [];
  let away = false;

  const restoreAll = async () => {
    if (!stopping.signal.aborted) await Promise.all(restores.map((restore) => restore()));
  };
  // Every failed connection also emits an error; the outage is logged once, at its start.
  producer.on("error", () => undefined);
  consumer.on("error", () => undefined);
  producer.on("close", () => {
    if (away || stopping.signal.aborted) return;
    away = true;
    log.warn("jobs.queue_away");
  });
  producer.on("ready", () => {
    if (away) log.info("jobs.queue_back");
    away = false;
    void restoreAll();
  });
  const timer = setInterval(() => {
    void restoreAll();
    for (const clean of cleans) void clean();
  }, restoreEveryMs);
  timer.unref();

  const start = ({
    name,
    run,
    sweeps = [],
    timeoutMs,
    concurrency = 1,
    attempts = ATTEMPTS,
    once = false,
    alike,
  }: Job) => {
    const failed = (phase: string) => (error: unknown) => {
      // During an outage BullMQ repeats the same error for every command.
      if (!away) log.warn("jobs.failed", { job: name, phase, kind: kindOf(error) });
    };
    // Without `skipVersionCheck` BullMQ asks for the version once, and an outage at that moment ends the queue for good.
    const shared = { prefix, skipVersionCheck: true };
    const queue = new Queue<Data>(name, {
      ...shared,
      connection: producer,
      defaultJobOptions: {
        attempts,
        backoff: { type: "exponential", delay: FIRST_RETRY_MS },
        removeOnComplete: { age: Math.ceil(keepDoneMs / 1_000), count: KEEP_COMPLETED },
        removeOnFail: { age: Math.ceil(reportMs / 1_000), count: KEEP_FAILED },
      },
    });
    queue.on("error", failed("queue"));

    /** Whether Postgres may hold work the queue was never told of: at start, and after a refused request. */
    let missed = true;
    const enqueue = async (id: string) => {
      try {
        if (producer.status !== "ready") throw new Error("jobs: the queue is away");
        // BullMQ takes no notice of a `ttl` beside `keepLastIfActive` (6.9.0, interfaces/deduplication-options).
        const apartMs = sweeps.find((sweep) => sweep.id === id)?.apartMs;
        // BullMQ adds no second job under an id it still has, and takes no `:` in one (docs.bullmq.io/guide/jobs/job-ids).
        await queue.add(
          name,
          { id },
          {
            ...(once ? { jobId: encodeURIComponent(id) } : {}),
            ...(once && alike === undefined
              ? {}
              : {
                  deduplication: {
                    id: alike?.(id) ?? id,
                    ...(apartMs === undefined ? { keepLastIfActive: true } : { ttl: apartMs }),
                  },
                }),
          },
        );
      } catch (error) {
        missed = true;
        throw error;
      }
    };

    const restore = async () => {
      if (sweeps.length === 0 || producer.status !== "ready") return;
      try {
        if (!missed) {
          const schedulers = await Promise.all(sweeps.map(({ id }) => queue.getJobScheduler(id)));
          if (!schedulers.includes(undefined)) return;
        }
        missed = false;
        // At once, without a question first: Valkey may take a request whose answer comes too late.
        await Promise.all(
          sweeps.map(async ({ id, cron }) => {
            await enqueue(id);
            await queue.upsertJobScheduler(id, { pattern: cron, tz: "UTC" }, { name: TICK, data: { id } });
          }),
        );
      } catch (error) {
        missed = true;
        failed("restore")(error);
      }
    };

    // A job holds a member's DID, and so does the queue's event for a repeated request, which nothing here reads.
    // BullMQ 6.9.0 drops an old job only when another of its queue ends (KeepJobs), and an event only once there are
    // about 10,000, so on a quiet queue both would stay.
    const clean = async () => {
      if (producer.status !== "ready") return;
      try {
        await queue.clean(keepDoneMs, 0, "completed");
        await queue.clean(reportMs, 0, "failed");
        await producer.xtrim(queue.toKey("events"), "MINID", Date.now() - keepDoneMs);
      } catch (error) {
        failed("clean")(error);
      }
    };

    // BullMQ's own `maxStartedAttempts` would count the starts that only found the job's turn had not come.
    const attemptOf = (job: { readonly attemptsStarted: number; readonly data: Data }) =>
      job.attemptsStarted - (job.data.waited ?? 0);
    const busyForMs = elsewhereMs * (2 ** (attempts - 1) - 1);

    const worker = new Worker<Data>(
      name,
      async (job, token, lost) => {
        const attempt = attemptOf(job);
        // As when each start before this one killed its process.
        if (attempt > attempts) throw new UnrecoverableError("started more often than it may");
        const last = attempt === attempts;
        const scheduled = job.name === TICK;
        const late = AbortSignal.timeout(timeoutMs);
        const signals = [stopping.signal, late, ...(lost === undefined ? [] : [lost])];
        let done: void | "elsewhere" | "busy";
        try {
          // BullMQ's scheduler cannot deduplicate, so its job asks for the run like any other caller.
          done = await (scheduled ? enqueue(job.data.id) : run(job.data.id, AbortSignal.any(signals)));
        } catch (error) {
          const reason = stopping.signal.aborted
            ? "stopping"
            : late.aborted
              ? "timeout"
              : lost?.aborted === true
                ? "lost"
                : "error";
          throw new JobFailure(scheduled ? "schedule" : "run", error, reason, last);
        }
        if (done === "busy") {
          const now = Date.now();
          const { waited = 0, busySince = now } = job.data;
          if (now - busySince >= busyForMs || now - job.timestamp >= busyForMs * BUSY_AGE)
            throw new JobFailure("run", new NoTurnCame(), "error", last);
          // Counted before it is put back: a process that dies in between leaves the job one attempt more, not less.
          await job.updateData({ ...job.data, waited: waited + 1, busySince });
          await job.moveToDelayed(Date.now() + BUSY_MS, token);
          throw new DelayedError();
        }
        if (done !== "elsewhere") return;
        if (last) throw new JobFailure("run", new NoCopyCould(), "error", last);
        // A job put back this way keeps its place under its id (docs.bullmq.io/patterns/process-step-jobs, BullMQ 6.9.0).
        await job.moveToDelayed(Date.now() + elsewhereMs * 2 ** (attempt - 1), token);
        log.warn("jobs.failed", { job: name, phase: "elsewhere", attempt });
        throw new DelayedError();
      },
      {
        ...shared,
        connection: consumer,
        concurrency,
        lockDuration: lockMs,
        stalledInterval: lockMs,
        // Stalls count as starts: a scheduler's job has no limit of its own, and would kill its worker for ever.
        maxStalledCount: attempts,
      },
    );
    worker.on("error", failed("worker"));
    worker.on("lockRenewalFailed", (ids) => {
      for (const id of ids) worker.cancelJob(id);
    });
    worker.on("failed", (job, error) => {
      if (job === undefined) return;
      const attempt = attemptOf(job);
      // A job that stalled or started too often is ended without a run.
      const { kind, reason } = error instanceof JobFailure ? error : { kind: error.name, reason: "queue" };
      // Only a job with no attempt left has an end time.
      if (job.finishedOn === undefined) log.warn("jobs.failed", { job: name, phase: "run", attempt, kind, reason });
      else log.error("jobs.exhausted", { job: name, attempt, kind, reason });
    });

    queues.push(queue);
    workers.push(worker);
    restores.push(restore);
    cleans.push(clean);
    void restore();
    return { enqueue };
  };

  const exhausted = async () => {
    if (producer.status !== "ready") return undefined;
    try {
      // BullMQ orders a queue's failed jobs by when they ended.
      const since = Date.now() - reportMs;
      const counts = await Promise.all(queues.map((queue) => producer.zcount(queue.toKey("failed"), since, "+inf")));
      return counts.reduce((sum, count) => sum + count, 0);
    } catch {
      // The queue went away while asked; the caller shows no number.
      return undefined;
    }
  };

  const endWork = async () => {
    clearInterval(timer);
    stopping.abort();
    const late = Promise.withResolvers<boolean>();
    const limit = setTimeout(() => late.resolve(true), STOP_WITHIN_MS);
    const cut = await Promise.race([late.promise, Promise.all(workers.map((w) => w.close())).then(() => false)]);
    clearTimeout(limit);
    if (cut) {
      log.warn("jobs.stop_cut");
      await Promise.race([Promise.allSettled(workers.map((w) => w.disconnect())), Bun.sleep(100)]);
    }
  };
  let ended: Promise<void> | undefined;
  const stopWork = () => (ended ??= endWork());
  const stop = async () => {
    await stopWork();
    producer.disconnect();
    consumer.disconnect();
  };
  return { start, exhausted, stopWork, stop };
}
