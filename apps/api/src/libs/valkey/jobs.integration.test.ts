// Background jobs on a real Valkey and Postgres: what is asked for and what Postgres holds is done, whatever happens to
// the queue, a worker or the process. Fails, never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type Connection, probeAnswer } from "@unset-sh/server-kit";
import { Queue } from "bullmq";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { clientOf } from "./client.ts";
import { storedUnder } from "./test-stored.ts";
import { type AppOptions, startApp, TABLES } from "./test-jobs-app.ts";
import { Relay } from "./test-relay.ts";
import { wipeQueue } from "./test-wipe.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("jobs.integration.test.ts needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);

/** Long enough for a stalled job to be found and run again with `LOCK_MS`, on a loaded machine. */
const SOON_MS = 20_000;
const LOCK_MS = 1_000;

let postgres: TestPostgres;
let database: string;
let connection: Connection;
let prefix: string;
const ends: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
});
afterAll(async () => {
  valkey.close();
  // Drops the database of every test.
  await postgres.stop();
}, 30_000);
// An app whose queue is silent takes up to its 5 s to stop, which is also the default limit here.
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
  await wipe();
  // An app that kept its connections would leave none for the last tests of this file: Postgres has 100 by default.
  await until(async () => (await connected()) === 0);
}, 30_000);

/** A database and queue keys of the test's own. */
async function setUp() {
  database = await postgres.createDatabase();
  await postgres.sql(database, `${TABLES}; GRANT ALL ON work, run, run_n_seq TO migrator`);
  connection = {
    hostname: postgres.host,
    port: postgres.port,
    database,
    username: "migrator",
    password: postgres.migratorPassword,
    tls: false,
  };
  prefix = `jobs-test-${crypto.randomUUID()}`;
}

/** The connections the test's apps have to its database. */
const connected = async () =>
  Number(
    await query(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND usename = 'migrator'`),
  );

/** Every key the queue has, gone, as after a lost volume. */
const wipe = () => wipeQueue(valkey, prefix);

/** Asks BullMQ about the app's queue, as another client of it. */
async function inQueue<T>(ask: (queue: Queue) => Promise<T>) {
  const { hostname, port } = new URL(VALKEY.url);
  const queue = new Queue("work", {
    connection: { host: hostname, port: Number(port), password: VALKEY.password },
    prefix,
  });
  try {
    return await ask(queue);
  } finally {
    await queue.close();
  }
}
const schedules = async () =>
  (await inQueue((queue) => queue.getJobSchedulers()))
    .map(({ key, pattern }) => ({ key, pattern }))
    .toSorted((a, b) => a.key.localeCompare(b.key));

const stored = () => storedUnder(valkey, prefix);

const optionsOf = (copy: string, more: Partial<AppOptions> = {}): AppOptions => ({
  postgres: connection,
  valkey: VALKEY,
  prefix,
  copy,
  lockMs: LOCK_MS,
  restoreEveryMs: 500,
  ...more,
});

/** The app inside this process, with what it logged. */
function here(copy: string, more?: Partial<AppOptions>) {
  const lines: Record<string, unknown>[] = [];
  const app = startApp(optionsOf(copy, more), (line) => lines.push(JSON.parse(line) as Record<string, unknown>));
  ends.push(app.stop);
  return { ...app, lines, logged: (event: string) => lines.filter((line) => line.event === event) };
}

/** The app as its own process. */
function apart(copy: string, more?: Partial<AppOptions>) {
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/test-jobs-app.ts`], {
    env: { PATH: process.env.PATH ?? "", JOBS_APP: JSON.stringify(optionsOf(copy, more)) },
    stdout: "ignore",
    stderr: "inherit",
  });
  ends.push(() => {
    child.kill("SIGKILL");
    return child.exited;
  });
  return child;
}

async function relayed() {
  const relay = new Relay(VALKEY.url);
  await relay.up();
  ends.push(() => relay.down());
  return relay;
}

const query = (text: string) => postgres.sql(database, text);
const want = (id: string, hold?: string) =>
  query(`INSERT INTO work (id, hold) VALUES ('${id}', ${hold === undefined ? "NULL" : `'${hold}'`})
    ON CONFLICT (id) DO UPDATE SET version = work.version + 1`);
const release = (id: string) => query(`UPDATE work SET hold = NULL WHERE id = '${id}'`);
const isDone = async (id: string) => (await query(`SELECT done = version FROM work WHERE id = '${id}'`)) === "t";
const runsOf = async (id: string) => Number(await query(`SELECT count(*) FROM run WHERE id = '${id}'`));
/** Asks for a run once the app, just started, has reached the queue. */
const ask = (app: { enqueue: (id: string) => Promise<void> }, id: string) =>
  until(() =>
    app.enqueue(id).then(
      () => true,
      () => false,
    ),
  );
/** Pairs of runs for one id that were under way at the same moment. */
const overlaps = async () =>
  Number(
    await query(`SELECT count(*) FROM run a JOIN run b ON a.id = b.id AND a.n < b.n
      AND b.started < coalesce(a.ended, 'infinity') AND a.started < coalesce(b.ended, 'infinity')`),
  );

async function until(holds: () => Promise<boolean> | boolean, ms = SOON_MS) {
  const end = performance.now() + ms;
  while (!(await holds())) {
    if (performance.now() > end) throw new Error(`not within ${ms} ms: ${holds.toString()}`);
    await Bun.sleep(50);
  }
}

test("a change saved while the queue is away is refused by the queue, and done once it is back", async () => {
  await setUp();
  const relay = await relayed();
  await relay.down();
  const app = here("a", { valkey: { ...VALKEY, url: relay.url }, restoreEveryMs: 60_000 });
  await want("alice");
  await expect(app.enqueue("alice")).rejects.toThrow();
  expect(await app.exhausted()).toBeUndefined();
  expect(await isDone("alice")).toBe(false);
  await relay.up();
  await until(() => isDone("alice"));
  expect(app.logged("jobs.queue_away")).toHaveLength(1);
  expect(app.logged("jobs.queue_back")).toHaveLength(1);
}, 60_000);

test("a silent queue refuses a request within the timeout, and work goes on when it answers", async () => {
  await setUp();
  const relay = await relayed();
  const app = here("a", { valkey: { ...VALKEY, url: relay.url } });
  await want("alice");
  await ask(app, "alice");
  await until(() => isDone("alice"));
  relay.mode = "mute";
  await want("alice");
  const from = performance.now();
  await expect(app.enqueue("alice")).rejects.toThrow();
  expect(performance.now() - from).toBeLessThan(VALKEY.timeoutMs + 1_000);
  relay.mode = "open";
  await until(() => isDone("alice"));
}, 60_000);

test("a worker whose finished job was never acknowledged takes the next one", async () => {
  await setUp();
  const relay = await relayed();
  const app = here("a", { valkey: { ...VALKEY, url: relay.url } });
  await want("alice", "open");
  await ask(app, "alice");
  await until(async () => (await runsOf("alice")) === 1);
  // Valkey hears the worker, and its answers are lost, as when a network drops a connection without a word.
  relay.mode = "deaf";
  await release("alice");
  await until(() => isDone("alice"));
  await Bun.sleep(1_000);
  relay.mode = "open";
  await want("bob");
  await until(() => isDone("bob"), 45_000);
}, 90_000);

test("after an outage of over a minute the same process works on, with what was saved meanwhile", async () => {
  await setUp();
  const relay = await relayed();
  const app = here("a", { valkey: { ...VALKEY, url: relay.url } });
  await want("before");
  await ask(app, "before");
  await until(() => isDone("before"));
  await relay.down();
  await want("during");
  await expect(app.enqueue("during")).rejects.toThrow();
  await Bun.sleep(65_000);
  await relay.up();
  await until(() => isDone("during"));
  await want("after");
  await ask(app, "after");
  await until(() => isDone("after"));
}, 120_000);

test("a job whose worker is killed is done by another, and the next request for it runs", async () => {
  await setUp();
  const first = apart("first");
  await want("alice", "open");
  await until(async () => (await runsOf("alice")) === 1);
  first.kill("SIGKILL");
  await first.exited;
  const second = here("second");
  // Asked again while the dead worker's job still holds the deduplication key.
  await ask(second, "alice");
  await release("alice");
  await until(() => isDone("alice"));
  const runs = await runsOf("alice");
  await want("alice");
  await second.enqueue("alice");
  await until(() => isDone("alice"));
  expect(await runsOf("alice")).toBeGreaterThan(runs);
}, 60_000);

test("a job that kills its workers stops after its attempts and is reported, and a later one does its work", async () => {
  await setUp();
  await want("alice", "die");
  for (const copy of ["one", "two"]) await apart(copy, { attempts: 2 }).exited;
  expect(await runsOf("alice")).toBe(2);
  await release("alice");
  const app = here("three", { attempts: 2 });
  await until(() => app.logged("jobs.exhausted").length === 1);
  expect(app.logged("jobs.exhausted")).toMatchObject([{ job: "work", attempt: 3 }]);
  await until(() => isDone("alice"));
  expect(await app.exhausted()).toBe(1);
}, 60_000);

test("a job that keeps failing is retried, then reported without its error's text", async () => {
  await setUp();
  const app = here("a", { attempts: 2 });
  await want("alice", "fail");
  await ask(app, "alice");
  await until(() => app.logged("jobs.exhausted").length === 1);
  expect(await runsOf("alice")).toBe(2);
  expect(app.logged("jobs.failed")).toMatchObject([{ job: "work", phase: "run", attempt: 1, kind: "TypeError" }]);
  expect(app.logged("jobs.exhausted")).toMatchObject([{ job: "work", attempt: 2, kind: "TypeError", level: "error" }]);
  expect(JSON.stringify(app.lines)).not.toMatch(/secret|alice/);
  expect(await app.exhausted()).toBe(1);
}, 60_000);

test("a failed job leaves its error's class in the queue, never its text, stack or cause", async () => {
  await setUp();
  const app = here("a", { attempts: 2 });
  await want("alice", "fail");
  await ask(app, "alice");
  await until(() => app.logged("jobs.failed").length === 1);
  const afterFirst = await stored();
  await until(() => app.logged("jobs.exhausted").length === 1);
  const afterLast = await stored();
  for (const text of [afterFirst, afterLast]) {
    expect(text).not.toMatch(/secret|test-jobs-app|jobs\.ts/);
    expect(text).toContain("run: TypeError");
  }
}, 60_000);

test("a job that gave up stays reported after a later success, until its time is over", async () => {
  await setUp();
  await want("bob");
  const app = here("a", { attempts: 1, reportMs: 5_000 });
  // Nobody asks for bob, so the look for unfinished work at the start is over: it would ask for alice a second time.
  await until(() => isDone("bob"));
  await want("alice", "fail");
  await app.enqueue("alice");
  await until(() => app.logged("jobs.exhausted").length === 1);
  await release("alice");
  await app.enqueue("alice");
  await until(() => isDone("alice"));
  await Bun.sleep(500);
  expect(await app.exhausted()).toBe(1);
  await until(async () => (await app.exhausted()) === 0);
}, 60_000);

test("a job that gave up leaves the queue once its time is over, with no other job to push it out", async () => {
  await setUp();
  const app = here("a", { attempts: 1, reportMs: 2_000, keepDoneMs: 1_000 });
  await want("alice", "fail");
  await ask(app, "alice");
  await until(() => app.logged("jobs.exhausted").length > 0);
  expect(await stored()).toContain("alice");
  await query("DELETE FROM work");
  await until(async () => !(await stored()).includes("alice"));
}, 60_000);

test("a job that was done leaves the queue once its time is over, with no other job to push it out", async () => {
  await setUp();
  const app = here("a", { keepDoneMs: 2_000 });
  await want("alice");
  await ask(app, "alice");
  await until(() => isDone("alice"));
  expect(await stored()).toContain("alice");
  await until(async () => !(await stored()).includes("alice"));
}, 60_000);

test("a silent queue holds the health answer up for a second at most, and is left out of it", async () => {
  await setUp();
  const relay = await relayed();
  const app = here("a", { valkey: { ...VALKEY, url: relay.url, timeoutMs: 5_000 } });
  const health = probeAnswer(
    () => Promise.resolve(true),
    undefined,
    async () => ({ jobsExhausted: (await app.exhausted()) ?? -1 }),
  );
  const ask = async () => (await health(new Request("http://127.0.0.1/health"))).json();
  await until(async () => ((await ask()) as { jobsExhausted?: number }).jobsExhausted === 0);
  relay.mode = "mute";
  const from = performance.now();
  expect(await ask()).toEqual({ status: "ok" });
  expect(performance.now() - from).toBeLessThan(2_000);
}, 60_000);

test("two copies share one schedule", async () => {
  await setUp();
  await want("alice");
  const everySecond = { cron: "* * * * * *", sweepId: "alice" };
  const [one, two] = [here("one", everySecond), here("two", everySecond)];
  await Promise.all([ask(one, "alice"), ask(two, "alice")]);
  // The schedule has run a few times, so both copies have registered it.
  await until(async () => (await runsOf("alice")) >= 5);
  // Asked of BullMQ: a second one's runs are merged with the first one's, so counting runs shows nothing.
  expect(await schedules()).toEqual([{ key: "alice", pattern: "* * * * * *" }]);
}, 60_000);

test("a sweep that is held apart runs no sooner after the last, whether a copy starts or its time comes", async () => {
  await setUp();
  await want("alice");
  const spaced = { cron: "* * * * * *", sweepId: "alice", apartMs: 2_500 };
  here("one", spaced);
  await until(async () => (await runsOf("alice")) >= 1);
  // The start of another copy is no reason either.
  here("two", spaced);
  await until(async () => (await runsOf("alice")) >= 4);
  const least = `SELECT min(gap) > interval '2.3 seconds'
    FROM (SELECT started - lag(started) OVER (ORDER BY started) AS gap FROM run WHERE id = 'alice') AS gaps`;
  expect(await query(least)).toBe("t");
}, 60_000);

test("two copies run one job at a time, and a change made during a run gets one more run", async () => {
  await setUp();
  const [one, two] = [here("one"), here("two")];
  await want("alice", "open");
  await ask(one, "alice");
  await until(async () => (await runsOf("alice")) === 1);
  await want("alice");
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? one : two).enqueue("alice")));
  await want("bob");
  await ask(two, "bob");
  await until(() => isDone("bob"));
  expect(await runsOf("alice")).toBe(1);
  await release("alice");
  await until(() => isDone("alice"));
  expect(await query("SELECT string_agg(version::text, ',' ORDER BY n) FROM run WHERE id = 'alice'")).toBe("1,2");
  expect(await overlaps()).toBe(0);
}, 60_000);

test("scheduled runs and requests never overlap across two copies", async () => {
  await setUp();
  await want("alice", "open");
  const everySecond = { cron: "* * * * * *", sweepId: "alice" };
  const [one, two] = [here("one", everySecond), here("two", everySecond)];
  await until(async () => (await runsOf("alice")) === 1);
  await want("alice");
  await Promise.all([one.enqueue("alice"), two.enqueue("alice")]);
  // The schedule fires several times while the first run is held.
  await Bun.sleep(3_000);
  expect(await runsOf("alice")).toBe(1);
  await release("alice");
  await until(() => isDone("alice"));
  expect(await overlaps()).toBe(0);
}, 60_000);

test("a job with several schedules keeps each at its own times, and restores one that was lost", async () => {
  await setUp();
  await want("alice");
  await want("bob");
  here("a", { cron: "* * * * * *", sweepId: "alice", others: [{ id: "bob", cron: "*/4 * * * * *" }] });
  await until(async () => (await runsOf("bob")) >= 3);
  // Each ran once at the start too.
  expect(await runsOf("alice")).toBeGreaterThan(2 * (await runsOf("bob")) - 2);
  const both = [
    { key: "alice", pattern: "* * * * * *" },
    { key: "bob", pattern: "*/4 * * * * *" },
  ];
  expect(await schedules()).toEqual(both);
  await inQueue((queue) => queue.removeJobScheduler("bob"));
  await until(async () => (await schedules()).length === 2);
  expect(await schedules()).toEqual(both);
  const before = await runsOf("bob");
  await until(async () => (await runsOf("bob")) >= before + 2);
}, 60_000);

test("a copy that may run two at once does another id's work during a long run, and still one run per id", async () => {
  await setUp();
  const app = here("a", { concurrency: 2 });
  await want("alice", "open");
  await ask(app, "alice");
  await until(async () => (await runsOf("alice")) === 1);
  await want("alice");
  await app.enqueue("alice");
  await want("bob");
  await app.enqueue("bob");
  await until(() => isDone("bob"));
  expect(await runsOf("alice")).toBe(1);
  await release("alice");
  await until(() => isDone("alice"));
  expect(await overlaps()).toBe(0);
}, 60_000);

test("a delivery asked for again while it waits, runs or is done runs once, whichever copy is asked", async () => {
  await setUp();
  const id = "did:plc:alice/2026-12-08T01:02:03.000Z";
  await want("busy", "open");
  await want(id, "open");
  const [one, two] = [here("one", { once: true }), here("two", { once: true, concurrency: 1 })];
  await ask(one, "busy");
  await ask(two, id);
  await until(async () => (await runsOf(id)) === 1);
  await want("waiting");
  for (const app of [one, two, one]) await app.enqueue("waiting");
  for (const app of [one, two, one]) await app.enqueue(id);
  await release("busy");
  await release(id);
  await until(async () => (await isDone(id)) && (await isDone("waiting")) && (await isDone("busy")));
  for (const app of [one, two]) await app.enqueue(id);
  await want("last");
  await one.enqueue("last");
  await until(() => isDone("last"));
  expect([await runsOf(id), await runsOf("waiting"), await runsOf("busy")]).toEqual([1, 1, 1]);
}, 60_000);

test("a restarted process finds what was saved and never asked for", async () => {
  await setUp();
  await want("alice");
  const first = apart("first");
  await until(() => isDone("alice"));
  first.kill("SIGTERM");
  expect(await first.exited).toBe(0);
  await want("alice");
  apart("second");
  await until(() => isDone("alice"));
}, 60_000);

test("a queue that loses everything twice, once during a run, loses no work", async () => {
  await setUp();
  const app = here("a");
  await want("alice", "open");
  await ask(app, "alice");
  await until(async () => (await runsOf("alice")) === 1);
  await want("bob");
  await ask(app, "bob");
  expect(await wipe()).toBeGreaterThan(0);
  // The held run no longer owns its job, so its signal ends it and the job is asked for again.
  await until(async () => (await runsOf("alice")) === 2);
  await release("alice");
  await until(async () => (await isDone("alice")) && (await isDone("bob")));
  await want("alice");
  expect(await wipe()).toBeGreaterThan(0);
  await until(() => isDone("alice"));
}, 60_000);

test("stopping ends a running job by its signal, and another copy does it", async () => {
  await setUp();
  const first = here("first");
  await want("alice", "open");
  await ask(first, "alice");
  await until(async () => (await runsOf("alice")) === 1);
  const from = performance.now();
  await first.stop();
  expect(performance.now() - from).toBeLessThan(2_000);
  // The log tells a stop from work that failed.
  expect(first.logged("jobs.failed")).toMatchObject([{ attempt: 1, reason: "stopping" }]);
  here("second");
  await release("alice");
  await until(() => isDone("alice"));
  expect(first.logged("jobs.stop_cut")).toEqual([]);
}, 60_000);

test("a request made while the process stops is taken, and done by another copy", async () => {
  await setUp();
  // Asked for once, so no sweep would find it.
  const first = here("first", { once: true });
  await want("before");
  await ask(first, "before");
  await until(() => isDone("before"));
  await first.stopWork();
  await want("alice");
  await first.enqueue("alice");
  await first.stop();
  expect(await runsOf("alice")).toBe(0);
  here("second", { once: true });
  await until(() => isDone("alice"));
}, 60_000);

test("stopping does not wait for a job that ignores its signal, nor for a queue that is away", async () => {
  await setUp();
  const relay = await relayed();
  const first = here("first", { valkey: { ...VALKEY, url: relay.url } });
  await want("alice", "stuck");
  await ask(first, "alice");
  await until(async () => (await runsOf("alice")) === 1);
  await relay.down();
  const from = performance.now();
  await first.stop();
  expect(performance.now() - from).toBeLessThan(7_000);
  expect(first.logged("jobs.stop_cut")).toHaveLength(1);
  here("second");
  await release("alice");
  await until(() => isDone("alice"));
}, 60_000);
