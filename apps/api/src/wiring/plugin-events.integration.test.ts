// A member's events reaching their plugins, by API processes of their own over real Postgres and Valkey: once each, only
// as the member's permission is when the plugin runs, and again when a run was cut off. The plugin runner is the test's
// (its socket is what libs/plugin-sandbox speaks). Fails, never skips, without PGHOST, PGUSER, VALKEY_URL and
// VALKEY_PASSWORD.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Connection } from "@unset-sh/server-kit";
import type { Did } from "../shared/identity/index.ts";
import { asUser } from "../shared/identity/test-user.ts";
import type { InstallationStore } from "../modules/plugins/broker.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { Relay } from "../libs/valkey/test-relay.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";
import { AUTHOR, CHANGED, NOTIFY, packageOf, type PluginAppOptions, PLUGINS, RAISED, READ } from "./test-plugin-app.ts";
import { startProcess, until } from "./test-process.ts";
import { putInstallation } from "../modules/plugins/test-ports.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("plugin-events.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);
const [ALICE, BOB, CAROL] = ["a", "b", "c"].map((letter) => `did:plc:${letter.repeat(24)}`) as [Did, Did, Did];
const HELD = { enabled: true, operations: [CHANGED, READ], author: AUTHOR } as const;

let postgres: TestPostgres;
let database: string;
let connection: Connection;
let store: InstallationStore;
let members: Awaited<ReturnType<typeof startTestMembers>>;
/** Each member's inbox, by DID. */
const users: Record<string, string> = {};
let prefix: string;
let runner: ReturnType<typeof startRunner>;
const ends: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(database, "backend");
  store = createPluginInstallations(await postgres.connectAs(database, "backend"));
  members = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  for (const did of [ALICE, BOB, CAROL]) {
    const headers = new Headers({ authorization: `Bearer ${await members.signIn(did)}` });
    users[did] = (await members.sessions.viewer(headers))?.userId ?? "";
  }
}, 60_000);
afterAll(async () => {
  valkey.close();
  await members?.close();
  await postgres?.stop();
});
/** Switches a plugin off for everyone; with `off` false, off and then on again. */
const everyone = async (plugin: string, off: boolean, image?: string) => {
  for (const state of off ? [true] : [true, false])
    await postgres.sql(
      database,
      `INSERT INTO app.plugin_switch (author, plugin, change, off, package, reason, operator)
       SELECT '${AUTHOR}', '${plugin}', count(*) + 1, ${state}, ${state ? "NULL" : `'${packageOf(plugin, image)}'`}, 'a test', 'a test' FROM app.plugin_switch WHERE plugin = '${plugin}'`,
    );
};
beforeEach(async () => {
  await postgres.sql(database, "TRUNCATE app.plugin_installation, app.plugin_switch");
  prefix = `plugin-events-test-${crypto.randomUUID()}`;
  runner = startRunner();
});
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
  await runner.stop();
  await wipeQueue(valkey, prefix);
});

type Run = {
  readonly plugin: string;
  readonly input: { readonly at: string };
  /** One call of the plugin's to Core, and its answer. */
  readonly read: () => Promise<unknown>;
  readonly notify: (notice: { readonly text: string; readonly dedupeKey?: string }) => Promise<unknown>;
  readonly end: (outcome?: object) => void;
  readonly closed: () => boolean;
};

/** A plugin runner that keeps each run until the test ends it, or ends it at once with `answer`. */
function startRunner() {
  type Socket = Bun.ServerWebSocket<{ closed: boolean; answered: PromiseWithResolvers<unknown>; calls: number }>;
  const runs: Run[] = [];
  let answer: object | undefined;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request, up) => {
      const data = { closed: false, answered: Promise.withResolvers<unknown>(), calls: 0 };
      return up.upgrade(request, { data }) ? undefined : new Response(null, { status: 404 });
    },
    websocket: {
      message(ws: Socket, raw) {
        const message = JSON.parse(String(raw)) as {
          type: string;
          plugin: string;
          input: Run["input"];
          result: unknown;
        };
        if (message.type === "answer") return ws.data.answered.resolve(message.result);
        const end = (outcome: object = { ok: true, value: null }) => {
          ws.send(JSON.stringify({ type: "outcome", outcome }));
        };
        const call = (operation: string, input: object) => {
          ws.data.answered = Promise.withResolvers();
          ws.data.calls += 1;
          ws.send(JSON.stringify({ type: "call", id: ws.data.calls, operation, input }));
          return ws.data.answered.promise;
        };
        runs.push({
          plugin: PLUGINS.find((name) => packageOf(name) === message.plugin) ?? message.plugin,
          input: message.input,
          read: () => call(READ, { key: "k" }),
          notify: (notice) => call(NOTIFY, notice),
          end,
          closed: () => ws.data.closed,
        });
        if (answer !== undefined) end(answer);
      },
      close(ws: Socket) {
        ws.data.closed = true;
      },
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    runs,
    answerWith: (outcome: object | undefined) => {
      answer = outcome;
    },
    stop: () => server.stop(true),
  };
}
const DONE = { ok: true, value: null };

/** An API process; `raise` saves a change of `did`'s profile there at `at`. */
function start(more: Partial<PluginAppOptions> = {}) {
  const app = startProcess("test-plugin-app.ts", {
    postgres: connection,
    valkey: VALKEY,
    prefix,
    runner: runner.url,
    ...more,
  } satisfies PluginAppOptions);
  ends.push(app.kill);
  let asked = 0;
  return {
    ...app,
    raise: (did: Did, at: string) => {
      asked += 1;
      return app.prompt(`${did}/${at}` as Did);
    },
    /** Whether every event raised here is in the queue or given up. */
    raised: () => app.logged(RAISED).length === asked,
  };
}

let minute = 0;
/** Another moment for each change. */
const moment = () => new Date(Date.parse("2026-12-08T01:00:00.000Z") + 60_000 * minute++).toISOString();
const runsAt = (at: string) => runner.runs.filter((run) => run.input.at === at);
/** Jobs that wait, for another try too, and those a worker has taken whose plugin the runner does not have now. */
const unbegun = async () => {
  const [waiting, active] = (await valkey.send("EVAL", [
    `local function ids(name) return redis.call("LRANGE", KEYS[1] .. name, 0, -1) end
     local waiting = ids("wait")
     for _, id in ipairs(redis.call("ZRANGE", KEYS[1] .. "delayed", 0, -1)) do table.insert(waiting, id) end
     return {waiting, ids("active")}`,
    "1",
    `${prefix}:plugin-event:`,
  ])) as [string[], string[]];
  const withRunner = (id: string) => {
    const [, at = "", plugin] = decodeURIComponent(id).split("/");
    return runsAt(at).some((run) => run.plugin === plugin && !run.closed());
  };
  return [...waiting, ...active.filter((id) => !withRunner(id))];
};
/**
 * Waits until whatever the events raised at `app` and `others` were to do has begun or never will. Events are queued and
 * run side by side, so the run of one raised last shows only that `app` works; the queue shows the rest.
 */
const settled = async (app: ReturnType<typeof start>, ...others: ReturnType<typeof start>[]) => {
  const at = moment();
  await putInstallation(store, asUser(CAROL), "feed", HELD);
  await app.raise(CAROL, at);
  await until(() => runsAt(at).length === 1);
  await until(() => [app, ...others].every((each) => each.raised()));
  await until(async () => (await unbegun()).length === 0);
};
/** Every value the queue holds, as text. */
const queued = async () => {
  const keys = (await valkey.send("KEYS", [`${prefix}:*`])) as string[];
  const hashes = await Promise.all(
    keys.map(async (key) =>
      (await valkey.send("TYPE", [key])) === "hash" ? JSON.stringify(await valkey.send("HGETALL", [key])) : key,
    ),
  );
  return hashes.join("\n");
};

test("a change runs each plugin that was granted it once, with the event and its time, and queues identifiers only", async () => {
  runner.answerWith(DONE);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  await putInstallation(store, asUser(ALICE), "feed", { enabled: true, operations: [READ], author: AUTHOR });
  await putInstallation(store, asUser(BOB), "notes", { ...HELD, enabled: false });
  const app = start();
  const at = moment();
  await app.raise(ALICE, at);
  await app.raise(BOB, at);
  // Runs start side by side, so a later event's may reach the runner first.
  await until(() => runsAt(at).length > 0);
  await settled(app);
  expect(runsAt(at).map(({ plugin, input }) => ({ plugin, input }))).toEqual([
    { plugin: "notes", input: { $type: CHANGED, at } as never },
  ]);
  const held = await queued();
  const version = (await store.get(ALICE, "notes"))?.version;
  expect(held).toContain(
    JSON.stringify(JSON.stringify({ id: `${CHANGED}/${at}/notes/${version}/${packageOf("notes")}.0/${ALICE}` })).slice(
      1,
      -1,
    ),
  );
  expect(held).not.toContain(READ);
}, 60_000);

test("an event raised again while it waits, runs or is done, in any process, runs once", async () => {
  for (const did of [ALICE, BOB]) await putInstallation(store, asUser(did), "notes", HELD);
  const [one, two] = [start(), start()];
  const at = moment();
  await one.raise(ALICE, at);
  await until(() => runsAt(at).length === 1);
  await two.raise(ALICE, at);
  await one.raise(ALICE, at);
  await settled(two, one);
  runsAt(at)[0]?.end();
  runner.answerWith(DONE);
  await settled(one, two);
  await two.raise(ALICE, at);
  await settled(two, one);
  expect(runsAt(at)).toHaveLength(1);
}, 60_000);

test("an event that waited is not run once its plugin was removed, switched off by its member or for everyone, lost the grant or was installed again", async () => {
  for (const change of [
    () => store.remove(ALICE, "notes"),
    () => putInstallation(store, asUser(ALICE), "notes", { ...HELD, enabled: false }),
    () => putInstallation(store, asUser(ALICE), "notes", { enabled: true, operations: [READ], author: AUTHOR }),
    () => store.remove(ALICE, "notes").then(() => putInstallation(store, asUser(ALICE), "notes", HELD)),
    () => everyone("notes", true),
    () => everyone("notes", false),
  ]) {
    runner.answerWith(undefined);
    await postgres.sql(database, "TRUNCATE app.plugin_switch");
    await putInstallation(store, asUser(BOB), "notes", HELD);
    await putInstallation(store, asUser(CAROL), "feed", HELD);
    await putInstallation(store, asUser(ALICE), "notes", HELD);
    const app = start();
    const [busy, at] = [moment(), moment()];
    for (const did of [BOB, CAROL]) await app.raise(did, busy);
    await until(() => runsAt(busy).length === 2);
    await app.raise(ALICE, at);
    await until(async () => (await queued()).includes(at));
    await change();
    runner.answerWith(DONE);
    for (const run of runsAt(busy)) run.end();
    await settled(app);
    expect(runsAt(at)).toEqual([]);
    await app.kill();
  }
}, 120_000);

test("a member's second event waits for their first without using up a try, and another member's runs meanwhile", async () => {
  for (const plugin of PLUGINS) await putInstallation(store, asUser(BOB), plugin, HELD);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const app = start();
  const [mine, theirs] = [moment(), moment()];
  await app.raise(BOB, mine);
  await until(() => runsAt(mine).length === 1);
  const [first] = runsAt(mine);
  // It asks for its turn more often than it has tries.
  await Bun.sleep(8_000);
  await app.raise(ALICE, theirs);
  await until(() => runsAt(theirs).length === 1, 2_000);
  runsAt(theirs)[0]?.end();
  expect([runsAt(mine).length, first?.closed()]).toEqual([1, false]);
  expect(app.logged("jobs.failed")).toEqual([]);
  // All its tries are left once its turn comes.
  runner.answerWith({ ok: false, error: "unavailable" });
  first?.end();
  await until(() => app.logged("jobs.exhausted").length === 1, 45_000);
  expect(app.logged("jobs.exhausted")).toMatchObject([{ job: "plugin-event", attempt: 5 }]);
  const second = runsAt(mine).slice(1);
  expect(second).toHaveLength(5);
  expect(second.every(({ plugin }) => plugin !== first?.plugin)).toBe(true);
}, 90_000);

test("a member's many saves wait as one event for each plugin, and the last save still gets a run after it", async () => {
  for (const plugin of PLUGINS) await putInstallation(store, asUser(BOB), plugin, HELD);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const app = start();
  const first = moment();
  await app.raise(BOB, first);
  await until(() => runsAt(first).length === 1);
  const saves = Array.from({ length: 20 }, moment);
  for (const at of saves) await app.raise(BOB, at);
  await until(() => app.raised());
  // The other plugin's first event, which stands for all of these. The one that runs keeps one for afterwards.
  expect(await unbegun()).toHaveLength(1);
  const theirs = moment();
  await app.raise(ALICE, theirs);
  await until(() => runsAt(theirs).length === 1, 2_000);
  const before = runner.runs.length;
  runner.answerWith(DONE);
  for (const run of runner.runs) if (!run.closed()) run.end();
  await settled(app);
  const later = runner.runs.slice(before).filter(({ input }) => [first, ...saves].includes(input.at));
  expect(later.map(({ plugin }) => plugin).toSorted()).toEqual(["feed", "notes"]);
  // The plugin that was running gets a run for what was saved meanwhile, with the time of one of those saves.
  const again = later.find(({ plugin }) => plugin === runner.runs.find(({ input }) => input.at === first)?.plugin);
  expect(saves).toContain(again?.input.at as string);
}, 60_000);

test("an event whose turn never comes is given up after its tries, and reported", async () => {
  for (const plugin of PLUGINS) await putInstallation(store, asUser(BOB), plugin, HELD);
  // It waits as long as four waits for another copy would take: 750 ms here.
  const app = start({ elsewhereMs: 50 });
  const at = moment();
  await app.raise(BOB, at);
  await until(() => app.logged("jobs.exhausted").length === 1);
  expect(app.logged("jobs.exhausted")).toMatchObject([{ job: "plugin-event", attempt: 5, kind: "NoTurnCame" }]);
  expect(runsAt(at)).toHaveLength(1);
}, 60_000);

/** Bob's two events, `forMs` in the queue behind runs of Alice and Carol before the second first finds the other going. */
async function busyAfter(forMs: number, elsewhereMs: number) {
  for (const plugin of PLUGINS) await putInstallation(store, asUser(BOB), plugin, HELD);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  await putInstallation(store, asUser(CAROL), "feed", HELD);
  const app = start({ elsewhereMs });
  const [before, at] = [moment(), moment()];
  for (const did of [ALICE, CAROL]) await app.raise(did, before);
  await until(() => runsAt(before).length === 2);
  await app.raise(BOB, at);
  await Bun.sleep(forMs);
  for (const run of runsAt(before)) run.end();
  await until(() => runsAt(at).length === 1);
  return { app, at };
}

test("the time an event was in the queue before its member was found busy is not time it waited for its turn", async () => {
  // It may wait 6 s for its turn here.
  const { app, at } = await busyAfter(7_000, 400);
  await Bun.sleep(3_000);
  expect(app.logged("jobs.failed")).toEqual([]);
  runner.answerWith(DONE);
  runsAt(at)[0]?.end();
  await until(() => runsAt(at).length === 2);
  expect(app.logged("jobs.failed")).toEqual([]);
}, 60_000);

test("an event asked for too long ago waits for no turn: its tries begin at once", async () => {
  // It may be 6 s old here, whatever it waited for.
  const { app } = await busyAfter(7_000, 50);
  await until(() => app.logged("jobs.failed").length > 0);
  expect(app.logged("jobs.failed")[0]).toMatchObject({ job: "plugin-event", attempt: 1, kind: "NoTurnCame" });
  expect(await queued()).not.toContain("busySince");
}, 60_000);

test("a plugin that fails is not run again, and one the runner could not run is", async () => {
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const app = start();
  const [failed, refused] = [moment(), moment()];
  runner.answerWith({ ok: false, error: "crashed" });
  await app.raise(ALICE, failed);
  await until(() => app.logged("plugin.event_failed").length === 1);
  expect(app.logged("plugin.event_failed")).toMatchObject([{ reason: "crashed" }]);
  runner.answerWith({ ok: false, error: "unavailable" });
  await app.raise(ALICE, refused);
  await until(() => runsAt(refused).length === 2);
  runner.answerWith(DONE);
  await until(() => runsAt(refused).length === 3);
  await settled(app);
  expect([runsAt(failed).length, runsAt(refused).length]).toEqual([1, 3]);
  expect(app.logged("jobs.exhausted")).toEqual([]);
}, 60_000);

test("a runner that stays away ends the event after its tries, which is reported", async () => {
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  runner.answerWith({ ok: false, error: "unavailable" });
  const app = start();
  const at = moment();
  await app.raise(ALICE, at);
  await until(() => app.logged("jobs.exhausted").length === 1, 45_000);
  expect(app.logged("jobs.exhausted")).toMatchObject([{ job: "plugin-event", attempt: 5 }]);
  expect(runsAt(at)).toHaveLength(5);
}, 90_000);

/**
 * A copy of the next image, whose packages are approved, with both its workers taken by runs of `at`: Bob's `notes` and
 * Carol's `feed`, since a member has one run at a time.
 */
async function nextImageBusy() {
  for (const plugin of PLUGINS) await everyone(plugin, false, "next");
  await putInstallation(store, asUser(BOB), "notes", HELD);
  await putInstallation(store, asUser(CAROL), "feed", HELD);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const next = start({ image: "next", elsewhereMs: 200 });
  const at = moment();
  for (const did of [BOB, CAROL]) await next.raise(did, at);
  await until(() => runsAt(at).length === 2);
  return { next, at };
}

test("an event of a package this copy does not have waits for a copy that has it", async () => {
  const { next, at: busy } = await nextImageBusy();
  const earlier = start({ elsewhereMs: 200 });
  const at = moment();
  await next.raise(ALICE, at);
  await until(() => earlier.logged("jobs.failed").length > 0);
  expect(earlier.logged("jobs.failed")[0]).toMatchObject({ job: "plugin-event", phase: "elsewhere", attempt: 1 });
  // The rollout ends, and the copies left have the package.
  await earlier.kill();
  runner.answerWith(DONE);
  for (const run of runsAt(busy)) run.end();
  await until(() => runsAt(at).length === 1);
  expect(next.logged("jobs.exhausted")).toEqual([]);
}, 60_000);

test("an event whose package no copy has any more is given up after its tries, and reported", async () => {
  const { next } = await nextImageBusy();
  const at = moment();
  await next.raise(ALICE, at);
  await until(async () => (await queued()).includes(at));
  await next.kill();
  const earlier = start({ elsewhereMs: 50 });
  // Bob's, Carol's and Alice's.
  await until(() => earlier.logged("jobs.exhausted").length === 3, 45_000);
  expect(earlier.logged("jobs.exhausted")[0]).toMatchObject({ job: "plugin-event" });
  expect(runsAt(at)).toEqual([]);
}, 90_000);

test("an event of a package this copy does not have is over once that package was switched off", async () => {
  const { next } = await nextImageBusy();
  const at = moment();
  await next.raise(ALICE, at);
  await until(async () => (await queued()).includes(at));
  await everyone("notes", true);
  await next.kill();
  const earlier = start({ elsewhereMs: 50 });
  await until(() => earlier.logged("jobs.exhausted").length === 1, 45_000);
  await everyone("feed", false);
  runner.answerWith(DONE);
  await settled(earlier);
  // Only Carol's, whose package was still the approved one.
  expect(earlier.logged("jobs.exhausted")).toHaveLength(1);
  expect(runsAt(at)).toEqual([]);
}, 90_000);

test.each(["kill", "terminate"] as const)(
  "a run whose process ends by %s is stopped, and another process runs the event again",
  async (how) => {
    await putInstallation(store, asUser(ALICE), "notes", HELD);
    const first = start();
    const at = moment();
    await first.raise(ALICE, at);
    await until(() => runsAt(at).length === 1);
    const second = start();
    await first[how]();
    // The signal ended the run, so the process did not have to wait for it.
    expect(first.logged("jobs.stop_cut")).toEqual([]);
    await until(() => runsAt(at)[0]?.closed() === true);
    await until(() => runsAt(at).length === 2);
    expect(await runsAt(at)[1]?.read()).toEqual({ ok: true, value: { key: "k" } });
    runsAt(at)[1]?.end();
    runner.answerWith(DONE);
    await settled(second);
    expect(runsAt(at)).toHaveLength(2);
  },
  60_000,
);

test("an event raised just before the process stops is run by the next one", async () => {
  runner.answerWith(DONE);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const first = start();
  await settled(first);
  const at = moment();
  // Whose plugins hold the event cannot be read until after the stop began.
  const locked = postgres.sql(
    database,
    "BEGIN; LOCK TABLE app.plugin_installation IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(1); COMMIT",
  );
  await Bun.sleep(200);
  await first.raise(ALICE, at);
  await Bun.sleep(200);
  expect(await first.terminate()).toBe(0);
  await locked;
  expect(first.logged("plugin.event_raise_failed")).toEqual([]);
  start();
  await until(() => runsAt(at).length === 1);
}, 60_000);

/** The texts in the member's inbox, oldest first. */
const inbox = async (did: Did) =>
  (
    await postgres.sql(
      database,
      `SELECT text FROM app.notification WHERE user_id = '${users[did]}' AND reason = 'plugin' ORDER BY created_at, text`,
    )
  )
    .split("\n")
    .filter((text) => text !== "");

test("an event asked for again after the queue forgot it runs again, and its notices are not sent again", async () => {
  await postgres.sql(database, "DELETE FROM app.notification");
  await putInstallation(store, asUser(ALICE), "notes", { ...HELD, operations: [CHANGED, NOTIFY] });
  const app = start({ users, keepDoneMs: 1_000 });
  const [at, next] = [moment(), moment()];
  await app.raise(ALICE, at);
  await until(() => runsAt(at).length === 1);
  for (const text of ["one", "two"]) expect(await runsAt(at)[0]?.notify({ text })).toMatchObject({ ok: true });
  runsAt(at)[0]?.end();
  await until(async () => (await queued()).includes(at));
  await until(async () => !(await queued()).includes(at));
  await app.raise(ALICE, at);
  await until(() => runsAt(at).length === 2);
  // What the plugin says may differ the second time: it read its own stored values again.
  for (const text of ["one, again", "two, again", "three"])
    expect(await runsAt(at)[1]?.notify({ text })).toMatchObject({ ok: true });
  runsAt(at)[1]?.end();
  expect(await inbox(ALICE)).toEqual(["one", "two", "three"]);
  await app.raise(ALICE, next);
  await until(() => runsAt(next).length === 1);
  await runsAt(next)[0]?.notify({ text: "of the next event" });
  expect(await inbox(ALICE)).toEqual(["one", "two", "three", "of the next event"]);
}, 60_000);

test("an event run again brings back no notice the member dismissed, whether or not the plugin gave it a key", async () => {
  await postgres.sql(database, "DELETE FROM app.notification; DELETE FROM app.notification_event");
  await putInstallation(store, asUser(ALICE), "notes", { ...HELD, operations: [CHANGED, NOTIFY] });
  const app = start({ users, keepDoneMs: 1_000 });
  const at = moment();
  await app.raise(ALICE, at);
  await until(() => runsAt(at).length === 1);
  await runsAt(at)[0]?.notify({ text: "one" });
  await runsAt(at)[0]?.notify({ text: "two", dedupeKey: "daily" });
  runsAt(at)[0]?.end();
  expect(await inbox(ALICE)).toEqual(["one", "two"]);
  await postgres.sql(database, "DELETE FROM app.notification");
  await until(async () => (await queued()).includes(at));
  await until(async () => !(await queued()).includes(at));
  await app.raise(ALICE, at);
  await until(() => runsAt(at).length === 2);
  expect(await runsAt(at)[1]?.notify({ text: "one" })).toMatchObject({ ok: true });
  expect(await runsAt(at)[1]?.notify({ text: "two", dedupeKey: "daily" })).toMatchObject({ ok: true });
  expect(await runsAt(at)[1]?.notify({ text: "three" })).toMatchObject({ ok: true });
  runsAt(at)[1]?.end();
  expect(await inbox(ALICE)).toEqual(["three"]);
}, 60_000);

test("a process killed after its plugin's notice was sent leaves the event to another, which sends it no second time", async () => {
  await postgres.sql(database, "DELETE FROM app.notification");
  await putInstallation(store, asUser(ALICE), "notes", { ...HELD, operations: [CHANGED, NOTIFY] });
  const first = start({ users });
  const at = moment();
  await first.raise(ALICE, at);
  await until(() => runsAt(at).length === 1);
  await runsAt(at)[0]?.notify({ text: "Your profile was changed." });
  await first.kill();
  start({ users });
  await until(() => runsAt(at).length === 2);
  await runsAt(at)[1]?.notify({ text: "Your profile was changed." });
  expect(await inbox(ALICE)).toEqual(["Your profile was changed."]);
}, 60_000);

test("a run whose permission was taken away and given back is refused, and the next event's run is not", async () => {
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const app = start();
  const [at, next] = [moment(), moment()];
  await app.raise(ALICE, at);
  await until(() => runsAt(at).length === 1);
  const [run] = runsAt(at);
  expect(await run?.read()).toEqual({ ok: true, value: { key: "k" } });
  await store.remove(ALICE, "notes");
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  expect(await run?.read()).toEqual({ ok: false, error: "denied" });
  run?.end();
  await app.raise(ALICE, next);
  await until(() => runsAt(next).length === 1);
  expect(await runsAt(next)[0]?.read()).toEqual({ ok: true, value: { key: "k" } });
}, 60_000);

test("an event raised while the queue is away is dropped and said so, and later ones run once it is back", async () => {
  runner.answerWith(DONE);
  await putInstallation(store, asUser(ALICE), "notes", HELD);
  const relay = new Relay(VALKEY.url);
  await relay.up();
  ends.push(() => relay.down());
  const app = start({ valkey: { ...VALKEY, url: relay.url } });
  await settled(app);
  await relay.down();
  await until(() => app.logged("jobs.queue_away").length === 1);
  const at = moment();
  await app.raise(ALICE, at);
  await until(() => app.logged("plugin.event_raise_failed").length === 1);
  await relay.up();
  await until(() => app.logged("jobs.queue_back").length === 1);
  await settled(app);
  expect(runsAt(at)).toEqual([]);
}, 60_000);
