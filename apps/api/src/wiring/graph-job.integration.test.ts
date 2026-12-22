// The graph job in processes of its own, over real Postgres and Valkey: what a member ended, or was sent, reaches the
// other side whatever happens to the process, the queue, the clock or the other member's host. The members' spaces are
// in memory (domains/graph/test-world.ts), behind HTTP. Fails, never skips, without PGHOST, PGUSER, VALKEY_URL and
// VALKEY_PASSWORD.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Connection } from "@unset-sh/server-kit";
import { createGraph, type Graph } from "../domains/graph/graph.ts";
import { A, B, C, inboxOf, world } from "../domains/graph/test-world.ts";
import type { Did } from "../domains/identity/index.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createGraphDue, type GraphDue } from "../libs/postgres/graph-due.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import type { GraphAppOptions } from "./test-graph-app.ts";
import { startProcess, until } from "./test-process.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("graph-job.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);
const FRIENDS = "sh.unset.space.friends";

let postgres: TestPostgres;
let database: string;
let connection: Connection;
let pool: Pool;
let due: GraphDue;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;
let prefix: string;
let hosts: ReturnType<typeof startHosts>;
/** The requests' side: what the members do in the app. */
let graph: Graph;
const ends: (() => Promise<unknown>)[] = [];
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(database, "backend");
  pool = await postgres.connectAs(database, "backend");
  due = createGraphDue(pool);
  signedIn = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  for (const did of [A, B, C]) await signedIn.signIn(did);
  await sql("CREATE TABLE app.grants AS SELECT * FROM app.oauth_session");
}, 60_000);
afterAll(async () => {
  valkey.close();
  await signedIn?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  prefix = `graph-test-${crypto.randomUUID()}`;
  await sql(`DELETE FROM app.graph_due; DELETE FROM app.erased_member;
    INSERT INTO app.oauth_session SELECT * FROM app.grants ON CONFLICT DO NOTHING`);
  hosts = startHosts();
  graph = createGraph({
    ...hosts.world.ports,
    pending: due.changed,
    ahead: async (did) => {
      const asked = await due.ahead(did);
      return async () => void (asked === null || (await due.finished(asked)));
    },
  });
});
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
  await hosts.stop();
  await wipe();
});

/** Every key the queue has, gone, as after a lost volume. */
const wipe = () => wipeQueue(valkey, prefix);

/** The members' hosts over HTTP: they go away, or hold one call before it arrives or once it is done. */
function startHosts() {
  const w = world();
  let down = false;
  let hold: { when: "before" | "after"; what: string; reached: () => void; go: Promise<void> } | undefined;
  /** Whose spaces are being worked on, and how often two visits to one member overlapped. */
  const reading = new Map<string, number>();
  let overlaps = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (request) => {
      if (down) return new Response(null, { status: 503 });
      const what = new URL(request.url).pathname.slice(1);
      const args = (await request.json()) as unknown[];
      const here = hold?.what === what ? hold : undefined;
      if (here !== undefined) hold = undefined;
      const wait = async (when: "before" | "after") => {
        if (here?.when !== when) return;
        here.reached();
        await here.go;
      };
      await wait("before");
      const who = String(args[0]);
      if (what === "reader.writers") {
        if ((reading.get(who) ?? 0) > 0) overlaps += 1;
        reading.set(who, (reading.get(who) ?? 0) + 1);
        await Bun.sleep(20);
        reading.set(who, (reading.get(who) ?? 1) - 1);
      }
      const [group = "", name = ""] = what.split(".");
      const port = (w.ports as unknown as Record<string, unknown>)[group];
      const call = (typeof port === "function" ? port : (port as Record<string, unknown>)[name]) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      const answer = Response.json({ value: await call(...args) });
      await wait("after");
      return answer;
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    world: w,
    overlaps: () => overlaps,
    setDown: (now: boolean) => {
      down = now;
    },
    holdNext: (when: "before" | "after", what: string) => {
      const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      hold = { when, what, reached: reached.resolve, go: go.promise };
      return { reached: reached.promise, release: go.resolve };
    },
    stop: () => server.stop(true),
  };
}

function start(copy: string, more: Partial<GraphAppOptions> = {}) {
  const options: GraphAppOptions = {
    postgres: connection,
    valkey: VALKEY,
    prefix,
    hosts: hosts.url,
    copy,
    notified: true,
    ...more,
  };
  const app = startProcess("test-graph-app.ts", options);
  ends.push(app.kill);
  return app;
}

const queued = async (did: Did) => (await sql(`SELECT count(*) FROM app.graph_due WHERE did = '${did}'`)) !== "0";
/** Passes the time until every member's next visit. */
const makeDue = () => sql("UPDATE app.graph_due SET due_at = now()");
/** The start visits everyone once; from here on a visit has another reason. */
const settled = async (app: ReturnType<typeof start>) => {
  await until(() => app.logged("graph.sync_done").length >= 3);
  await until(async () => (await sql("SELECT count(*) FROM app.graph_due")) === "0");
};

async function befriend() {
  await graph.ask(A, B, "friend");
  await graph.answer(B, A, true);
  await graph.inbox(A);
  expect(friends()).toEqual({ mine: true, theirs: true });
}
const friends = () => ({ mine: hosts.world.list(A, FRIENDS).has(B), theirs: hosts.world.list(B, FRIENDS).has(A) });
/** Alice ends it while Bob's host is away, so the notice to him is owed. */
async function endUndelivered() {
  const { foreign } = hosts.world.ports;
  const put = foreign.put.bind(foreign);
  foreign.put = () => Promise.resolve({ ok: false, failure: "pds_unreachable" });
  expect((await graph.end(A, B, "friend")).ok).toBe(true);
  foreign.put = put;
}
const endings = () =>
  [...hosts.world.spaces].filter(
    ([at, value]) => at.startsWith(`${inboxOf(B)} ${A} `) && (value as { kind?: string }).kind === "friend-ended",
  ).length;
/** Bob was told once, and nothing is left to do for Alice. */
async function delivered() {
  await until(async () => endings() > 0 && !(await queued(A)));
  expect(endings()).toBe(1);
}

test("an ending the other member's host missed is delivered, and his side ends too", async () => {
  await befriend();
  await endUndelivered();
  expect(friends()).toEqual({ mine: false, theirs: true });
  start("only");
  await until(() => endings() > 0);
  await makeDue();
  await delivered();
  await until(() => !friends().theirs);
}, 60_000);

test("a member is visited at once when prompted, without waiting for the next look", async () => {
  const app = start("only");
  await settled(app);
  const waits: number[] = [];
  for (let visits = 4; visits <= 6; visits += 1) {
    await due.changed(A);
    const from = performance.now();
    await app.prompt(A);
    await until(() => app.logged("graph.sync_done").length >= visits);
    waits.push(performance.now() - from);
    await until(async () => !(await queued(A)));
  }
  // Three looks in a row would take ten seconds.
  expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeLessThan(8_000);
}, 60_000);

test("what arrived in an inbox while no callback did is found by the look at everyone", async () => {
  await graph.ask(A, B, "friend");
  await graph.answer(B, A, true);
  await sql("DELETE FROM app.graph_due");
  expect(friends()).toEqual({ mine: false, theirs: true });
  start("only");
  await until(() => friends().mine);
}, 60_000);

test("a visit killed in the middle is made again by another process, although its key still holds the queue", async () => {
  await befriend();
  await endUndelivered();
  const held = hosts.holdNext("before", "foreign.put");
  const first = start("first");
  await held.reached;
  await first.kill();
  expect(await queued(A)).toBe(true);
  expect((await valkey.send("KEYS", [`${prefix}:graph:de:${A}`])) as string[]).not.toEqual([]);
  const second = start("second");
  await makeDue();
  await second.prompt(A);
  await until(() => endings() > 0);
  await makeDue();
  await delivered();
}, 90_000);

test("a visit killed once its notice had landed: the next one tells him nothing twice", async () => {
  await befriend();
  await endUndelivered();
  const held = hosts.holdNext("after", "foreign.put");
  const first = start("first");
  await held.reached;
  await first.kill();
  expect(endings()).toBe(1);
  start("second");
  await makeDue();
  const owed = () => [...hosts.world.own.keys()].some((at) => at.startsWith(`${A} sh.unset.graph.delivery `));
  await until(() => !owed());
  await makeDue();
  await delivered();
}, 90_000);

test("a change at the moment a visit finishes gets a visit of its own", async () => {
  const app = start("only");
  await settled(app);
  await due.changed(A);
  // The last a visit asks of the member's repo: once this is answered, all that is left is to say it is done.
  const held = hosts.holdNext("after", "published.list");
  await app.prompt(A);
  await held.reached;
  await graph.ask(C, A, "friend");
  await befriend();
  await endUndelivered();
  held.release();
  await until(() => endings() > 0);
  await makeDue();
  await delivered();
}, 90_000);

test("a queue emptied twice, once while it recovers, loses no member", async () => {
  await befriend();
  await endUndelivered();
  const held = hosts.holdNext("before", "foreign.put");
  start("only");
  await held.reached;
  await due.changed(C);
  expect(await wipe()).toBeGreaterThan(0);
  await until(async () => ((await valkey.send("KEYS", [`${prefix}:*`])) as string[]).length > 0);
  await wipe();
  held.release();
  await until(() => endings() > 0);
  await makeDue();
  await delivered();
  await until(async () => !(await queued(C)));
}, 90_000);

test("two copies of the API visit a member once at a time, and every member", async () => {
  const copies = [start("one"), start("two")];
  const visits = () => copies.reduce((sum, copy) => sum + copy.logged("graph.sync_done").length, 0);
  for (let round = 0; round < 5; round += 1) {
    const before = visits();
    for (const did of [A, B, C]) {
      await due.changed(did);
      await Promise.all(copies.map((copy) => copy.prompt(did)));
    }
    await until(async () => (await sql("SELECT count(*) FROM app.graph_due")) === "0");
    await until(() => visits() >= before + 3);
  }
  expect(hosts.overlaps()).toBe(0);
  for (const copy of copies) expect(copy.logged("graph.sync_failed")).toEqual([]);
}, 90_000);

test("a host that stays away wears nothing out, and the ending is delivered once it is back", async () => {
  await befriend();
  await endUndelivered();
  hosts.setDown(true);
  const app = start("only");
  const tries = () => app.logged("graph.sync_failed").filter(({ attempt }) => Number(attempt) >= 10);
  await until(async () => {
    await makeDue();
    await app.prompt(A);
    return tries().length > 0;
  }, 60_000);
  expect(await queued(A)).toBe(true);
  hosts.setDown(false);
  await makeDue();
  await until(() => endings() > 0);
  await makeDue();
  await delivered();
}, 120_000);

test.each([-3, 3])(
  "a process whose clock is %i days off visits again when Postgres says so",
  async (days) => {
    hosts.setDown(true);
    await due.changed(A);
    const app = start("wrong", { clockMs: days * 24 * 60 * 60_000 });
    const tries = () => sql(`SELECT attempts FROM app.graph_due WHERE did = '${A}'`);
    await until(async () => (await tries()) === "1");
    // Two more looks: the next visit is half a minute away by the only clock that counts.
    await Bun.sleep(11_000);
    expect(await tries()).toBe("1");
    hosts.setDown(false);
    await makeDue();
    await until(async () => !(await queued(A)));
    expect(app.logged("jobs.exhausted")).toEqual([]);
  },
  90_000,
);

test("a member erased during a visit is not queued again by it", async () => {
  await befriend();
  await endUndelivered();
  const held = hosts.holdNext("before", "foreign.put");
  const app = start("only");
  await held.reached;
  await createMemberRows(pool).forget({ did: A, userId: crypto.randomUUID(), sessionIds: [] });
  held.release();
  await until(() => app.logged("graph.sync_done").length + app.logged("graph.sync_failed").length >= 3);
  await Bun.sleep(1_000);
  expect(await queued(A)).toBe(false);
}, 60_000);

test("a process told to stop leaves a member it was visiting to the next", async () => {
  await befriend();
  await endUndelivered();
  const held = hosts.holdNext("before", "foreign.put");
  const first = start("first");
  await held.reached;
  expect(await first.terminate()).toBe(0);
  expect(await queued(A)).toBe(true);
  held.release();
  // The minutes until the visit cut short is made again, then the half minute until the one after a delivery.
  await makeDue();
  const second = start("second");
  await until(() => second.logged("graph.sync_done").some(({ attempt }) => attempt === 2));
  await makeDue();
  await delivered();
}, 60_000);
