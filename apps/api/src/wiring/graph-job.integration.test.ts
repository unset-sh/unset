// The graph job in processes of its own, over real Postgres and Valkey: what a member ended, or was sent, reaches the
// other side whatever happens to the process, the queue, the clock or the other member's host. The members' spaces are
// in memory (modules/graph/test-world.ts), behind HTTP. Fails, never skips, without PGHOST, PGUSER, VALKEY_URL and
// VALKEY_PASSWORD.
import { spaceAnswer } from "../libs/atproto/test-space-rules.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Connection } from "@unset-sh/server-kit";
import { createGraph, type Graph } from "../modules/graph/graph.ts";
import { A, B, C, inboxOf, underWay, world } from "../modules/graph/test-world.ts";
import { askerOf, type Did } from "../shared/identity/index.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createPdsCall, underLease } from "../libs/atproto/pds/pds-call.ts";
import { renewingPds, sessionOver } from "../libs/atproto/pds/test-session.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { createGraphDue, type GraphDue } from "../libs/postgres/graph-due.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { endHolders } from "../libs/postgres/test-locks.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createLogger } from "../shared/log/index.ts";
import { memberSpaces } from "./graph.ts";
import { wireGraphJob } from "./graph-job.ts";
import type { GraphAppOptions } from "./test-graph-app.ts";
import { startProcess, until } from "./test-process.ts";
import { wipeQueue } from "../libs/valkey/test-wipe.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("graph-job.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);
const FRIENDS = "sh.unset.space.friends";
const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });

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
  await sql(`DELETE FROM app.graph_due; DELETE FROM app.access_ended; DELETE FROM app.erased_member; DELETE FROM app.erasure_pending;
    INSERT INTO app.oauth_session SELECT * FROM app.grants ON CONFLICT DO NOTHING`);
  hosts = startHosts();
  graph = createGraph({
    ...hosts.world.ports,
    ended: createAccessEnded(pool),
    pending: async (did) => void (await due.changed(did)),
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
  const writes: { readonly by: unknown; readonly what: string }[] = [];
  let overlaps = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (request) => {
      if (down) return new Response(null, { status: 503 });
      const what = new URL(request.url).pathname.slice(1);
      const args = (await request.json()) as unknown[];
      // `tell` names who is told first, and whom it is about last.
      if (/\.(put|remove|ensure|add|bar)$/.test(what)) writes.push({ by: args[0], what });
      if (what === "tell") writes.push({ by: args[2], what });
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
    /** Each write and notice a process asked for on Alice's visits. */
    writes: () => writes.filter(({ by }) => by === A).map(({ what }) => what),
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
/** Bob was told once, and nothing is left to do for Alice, whose next visit is half a minute after one that delivered. */
async function delivered() {
  await until(async () => {
    // Not the time of a visit under way, which is minutes off.
    await sql(`UPDATE app.graph_due SET due_at = now() WHERE due_at BETWEEN now() AND now() + interval '1 minute'`);
    return endings() > 0 && !(await queued(A));
  });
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

const CHOSEN = "sh.unset.space.chosen";
const chosen = () => hosts.world.list(A, CHOSEN).has(B);
/** Alice takes Bob off the people she chose, and the process dies once that is recorded. */
const removeThenDie = () =>
  createAccessEnded(pool).begin({ actor: A, other: B, actions: ["remove_chosen"], askedAt: new Date().toISOString() });
const unfinished = async () => Number(await sql("SELECT count(*) FROM app.access_ended"));

test("a removal recorded by a process that died before any write is finished without the member", async () => {
  await graph.choose(A, B, true);
  await removeThenDie();
  expect({ chosen: chosen(), unfinished: await unfinished() }).toEqual({ chosen: true, unfinished: 1 });
  start("only");
  await makeDue();
  await until(async () => (await unfinished()) === 0);
  expect(chosen()).toBe(false);
}, 60_000);

const lists = (owner: Did) =>
  ["followers", "friends", "chosen"].filter((each) =>
    hosts.world.list(owner, `sh.unset.space.${each}`).has(owner === A ? B : A),
  );
test.each([
  {
    letIn: "a follow",
    ask: { step: "ask", me: A, other: B } as const,
    end: () => graph.removeFollower(B, A),
    kept: ["followers"],
  },
  {
    letIn: "a choice",
    ask: { step: "choose", me: B, other: A } as const,
    end: () => graph.choose(B, A, false),
    kept: ["chosen"],
  },
  {
    letIn: "an accepted friend request",
    before: () => graph.ask(A, B, "friend"),
    ask: { step: "answer", me: B, other: A } as const,
    end: () => graph.end(A, B, "friend"),
    kept: ["friends"],
  },
])(
  "$letIn killed between the list and its check is undone only when it was ended",
  async ({ before, ask, end, kept }) => {
    for (const ending of [false, true]) {
      await before?.();
      const held = hosts.holdNext("before", "members.add");
      const app = start("dies", { ask });
      await held.reached;
      // Ended while the write is on its way: all the ending had to do is done before that lands.
      if (ending) expect((await end()).ok).toBe(true);
      await app.kill();
      held.release();
      await until(() => lists(B).length > 0);
      expect(lists(B)).toEqual([...kept]);
      const access = await graph.access(A, B);
      expect(access.ok ? [...access.value.closed].map(String) : access).toEqual(ending ? [...kept] : []);
      const job = start("job");
      // Finishing the acceptance adds her once more, and that is checked as well; a day passes each time.
      await until(async () => {
        await sql(`UPDATE app.access_ended SET asked_at = asked_at - interval '1 day';
        UPDATE app.graph_due SET due_at = now() WHERE due_at > now() AND coalesce(split_part(place, '|', 1), '') = ''`);
        return (await unfinished()) === 0;
      });
      expect(lists(B)).toEqual(ending ? [] : [...kept]);
      await job.kill();
      await sql("DELETE FROM app.graph_due");
      hosts.world.spaces.clear();
      hosts.world.own.clear();
      for (const each of kept) hosts.world.list(B, `sh.unset.space.${each}`).clear();
    }
  },
  90_000,
);

test("a removal waits for a grant that was lost, and goes on by itself once the member is back", async () => {
  await graph.choose(A, B, true);
  await sql(`DELETE FROM app.oauth_session WHERE did = '${A}'`);
  await removeThenDie();
  const app = start("only");
  await makeDue();
  await until(async () => !(await queued(A)));
  expect({ chosen: chosen(), unfinished: await unfinished() }).toEqual({ chosen: true, unfinished: 1 });
  await sql("INSERT INTO app.oauth_session SELECT * FROM app.grants ON CONFLICT DO NOTHING");
  await until(async () => (await unfinished()) === 0);
  expect(chosen()).toBe(false);
  expect(app.logged("graph.look_failed")).toHaveLength(0);
}, 60_000);

test("a block recorded by a process that died before any write is finished without the member", async () => {
  await befriend();
  await graph.choose(A, B, true);
  const askedAt = new Date().toISOString();
  await createAccessEnded(pool).begin({
    actor: A,
    other: B,
    actions: ["block", "unfollow", "end_friendship"],
    askedAt,
  });
  const app = start("only");
  await makeDue();
  // A visit that fails once is made again after 30 seconds, by the look after that (libs/postgres/graph-due.ts).
  await until(async () => (await unfinished()) === 0, 45_000).catch((error: unknown) => {
    throw new Error(`visits that failed: ${app.logged("graph.sync_failed").length}`, { cause: error });
  });
  expect(chosen()).toBe(false);
  expect(friends()).toEqual({ mine: false, theirs: false });
  expect(await graph.safety(A, B)).toEqual({ ok: true, value: { blocked: true, muted: false } });
}, 60_000);

test("a friendship that ended is ended on the other side although nothing tells that member's app", async () => {
  await befriend();
  const app = start("only");
  await settled(app);
  await endUndelivered();
  await sql("DELETE FROM app.graph_due");
  await until(() => !friends().theirs);
  await until(async () => (await unfinished()) === 0);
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
  const owed = () => underWay(hosts.world.own, A).length > 0;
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

test("a follower whose server is away has the member visited often: it is asked once, and others are heard at once", async () => {
  const FOLLOWERS = "sh.unset.space.followers";
  const { ports, list } = hosts.world;
  for (const follower of [B, C]) await graph.ask(follower, A, "follow");
  const app = start("only");
  await settled(app);
  const visits = () => app.logged("graph.sync_done").length;
  /** They unfollow, and only the notice and the visit it leads to can take them off Alice's list. */
  const unfollows = async (follower: Did) => {
    const remove = ports.members.remove.bind(ports.members);
    ports.members.remove = async (did, ...rest) =>
      did === A ? { ok: false, failure: "session_ended" } : remove(did, ...rest);
    await graph.end(follower, A, "follow");
    ports.members.remove = remove;
  };
  await unfollows(C);
  const get = ports.own.get.bind(ports.own);
  let asked = 0;
  ports.own.get = (did, ...record) => {
    if (did !== C) return get(did, ...record);
    asked += 1;
    return Promise.resolve({ ok: false, failure: "pds_unreachable" });
  };
  const begunAt = Date.now();
  for (let turn = 0; turn < 12; turn += 1) {
    const before = visits();
    await due.changed(A);
    await app.prompt(A);
    await until(() => visits() > before);
  }
  expect(Date.now() - begunAt).toBeLessThan(30_000);
  expect(asked).toBe(1);
  await unfollows(B);
  await due.changed(A);
  await app.prompt(A);
  await until(() => !list(A, FOLLOWERS).has(B), 5_000);
  expect([...list(A, FOLLOWERS)]).toEqual([C]);
  expect(app.logged("graph.sync_failed")).toEqual([]);
  expect(await sql(`SELECT attempts FROM app.graph_due WHERE did = '${A}'`)).toBe("0");
}, 60_000);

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
  /** The failures in a row, written as a visit ends; 0 while one is under way. */
  const failures = () => sql(`SELECT attempts FROM app.graph_due WHERE did = '${A}'`).then(Number);
  // Each visit has ended before the next is due, so none is left that ends in an hour's wait once the host is back.
  for (let before = 0; before < 10; before = await failures()) {
    await makeDue();
    await until(async () => {
      await app.prompt(A);
      return (await failures()) > before;
    });
  }
  expect(await queued(A)).toBe(true);
  hosts.setDown(false);
  // A try that began while the host was away may still end, and put the next one off.
  await until(async () => {
    await makeDue();
    return endings() > 0;
  }, 60_000);
  await makeDue();
  await delivered();
}, 180_000);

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

/** Their erasure is on record and waits for its retry: every row of theirs is still here. */
const beginErasure = (did: Did) =>
  createErasedMembers(pool, { pool, log }, (_did, work) => work(new AbortController().signal)).begin(did);

/** Bob said yes, and only his notice in Alice's inbox says so: her next visit puts him on her list. */
async function accepted() {
  await graph.ask(A, B, "friend");
  await graph.answer(B, A, true);
  await sql("DELETE FROM app.graph_due");
  await due.changed(A);
  expect(friends()).toEqual({ mine: false, theirs: true });
}

test("a member erased during a visit has nothing more sent or written for them, then or by a later look", async () => {
  await befriend();
  await endUndelivered();
  const held = hosts.holdNext("before", "foreign.put");
  const app = start("only");
  await held.reached;
  await beginErasure(A);
  await eraseRows(pool, { did: A });
  const [before, left] = [hosts.writes().length, [...hosts.world.own.keys()].filter((at) => at.startsWith(A))];
  held.release();
  // The visit goes on with what it had read, and then everyone is looked at by another process.
  await until(() => app.logged("graph.sync_done").length + app.logged("graph.sync_failed").length >= 3);
  await due.sweep();
  start("next");
  await Bun.sleep(6_000);
  expect(hosts.writes().slice(before)).toEqual([]);
  expect([...hosts.world.own.keys()].filter((at) => at.startsWith(A))).toEqual(left);
  // The one notice that was on its way.
  expect(endings()).toBe(1);
}, 60_000);

test("nothing more is written for a member whose erasure begins after their inbox was read", async () => {
  await accepted();
  const held = hosts.holdNext("after", "reader.list");
  start("only");
  await held.reached;
  await beginErasure(A);
  const before = hosts.writes().length;
  held.release();
  await sql(`UPDATE app.graph_due SET due_at = now() WHERE did = '${A}'`);
  await Bun.sleep(6_000);
  expect(hosts.writes().slice(before)).toEqual([]);
  expect(friends().mine).toBe(false);
  // Nobody has them queued again, and what was queued waits in case they stay.
  await due.changed(C);
  await beginErasure(C);
  await sql(`DELETE FROM app.graph_due WHERE did = '${C}'`);
  await due.changed(C);
  await due.within(C, 0);
  expect(await due.ahead(C)).toBeNull();
  await due.sweep();
  expect(await queued(C)).toBe(false);
  await sql("DELETE FROM app.erasure_pending");
  await makeDue();
  await until(() => friends().mine);
}, 60_000);

test("the other member gets no notice from someone whose erasure began before it was sent", async () => {
  await befriend();
  await endUndelivered();
  await sql(`DELETE FROM app.graph_due WHERE did <> '${A}'`);
  const held = hosts.holdNext("before", "own.put");
  start("only");
  await held.reached;
  await beginErasure(A);
  held.release();
  await Bun.sleep(3_000);
  expect(endings()).toBe(0);
}, 60_000);

test("a visit whose lock went to another while its process slept writes nothing more when it wakes", async () => {
  await accepted();
  const slow = start("slow");
  // Her own record of the friendship; her list of friends is written after it.
  const held = hosts.holdNext("before", "own.put");
  await held.reached;
  slow.pause();
  await sql(endHolders(LockNamespace.graph, A));
  expect((await graph.block(A, B)).ok).toBe(true);
  await due.changed(A);
  const quick = start("quick");
  await until(async () => quick.logged("graph.sync_done").length > 0 && !(await queued(A)));
  await quick.terminate();
  expect(friends().mine).toBe(false);
  const before = hosts.writes().length;
  held.release();
  slow.resume();
  await until(() => slow.logged("lock.lost").length > 0);
  await Bun.sleep(2_000);
  expect(hosts.writes().slice(before)).toEqual([]);
  expect(friends().mine).toBe(false);
}, 90_000);

test("a visit writes nothing more once its process was told to stop", async () => {
  await accepted();
  const app = start("only");
  const held = hosts.holdNext("before", "own.put");
  await held.reached;
  const before = hosts.writes().length;
  const stopped = app.terminate();
  await Bun.sleep(200);
  held.release();
  expect(await stopped).toBe(0);
  expect(hosts.writes().slice(before)).toEqual([]);
  // At once: nothing failed, so nothing is waited out.
  start("next");
  await until(() => friends().mine);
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
  // The minutes until the visit cut short is made again.
  await makeDue();
  start("second");
  await delivered();
}, 60_000);

/** Alice's account now. */
let account = "her first";

/** Alice's spaces at a PDS that answers the look for one only when told to, through the adapters and the client. */
function pausedPds() {
  const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const writes: string[] = [];
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () =>
        sessionOver(async (at, init) => {
          if (init.method === "POST") writes.push(at.pathname.slice("/xrpc/".length));
          else if (at.searchParams.get("spaceType") === FRIENDS) {
            reached.resolve();
            await go.promise;
            return Response.json({ spaces: [{ space: `at:space/${A}/${FRIENDS}/self` }] });
          } else if (at.pathname.endsWith("getSpace")) return spaceAnswer(at.searchParams.get("space"));
          return Response.json({});
        }),
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => true,
    sameAccount: async (did) => askerOf(did)?.userId === account,
    log,
  });
  return { pdsCall, writes, reached: reached.promise, release: go.resolve };
}

type Paused = Pick<Awaited<ReturnType<typeof renewingPds>>, "pdsCall" | "writes" | "reached" | "release">;
type Happens = (visit: { lose: () => void; stop: () => void }) => unknown;
const pauses: [string, () => Paused | Promise<Paused>][] = [
  ["looks for the member's list", pausedPds],
  ["renews her credentials to write to it", () => renewingPds(FRIENDS)],
];
const happenings: [string, boolean, Happens][] = [
  ["nothing happens", true, () => undefined],
  ["its lock goes to another", false, ({ lose }) => lose()],
  ["her erasure begins", false, () => beginErasure(A)],
  ["the process is told to stop", false, ({ stop }) => stop()],
];
const cases = pauses.flatMap(([doing, pds]) =>
  happenings.map(([what, admits, happens]) => [`${doing} when ${what}`, admits, pds, happens] as const),
);
const signsUpAgain = () => void (account = "her second");

test.each([...cases, ["looks for the member's list when she signs up again", false, pausedPds, signsUpAgain] as const])(
  "a visit %s: whether it goes on to admit anyone is %p",
  async (_what, admits, pds, happens) => {
    await accepted();
    account = "her first";
    const { pdsCall, writes, reached, release } = await pds();
    let run: ((id: string, signal: AbortSignal) => Promise<void>) | undefined;
    let held = true;
    let looked = false;
    const stopping = new AbortController();
    wireGraphJob(
      {
        log,
        pool,
        graphDue: due,
        notified: true,
        ports: (lease) => ({
          ...hosts.world.ports,
          members: {
            ...hosts.world.ports.members,
            add: async (...asked) => {
              const added = await memberSpaces(underLease(pdsCall, lease), log).members.add(...asked);
              // The list is read back from the world, which has to have what this PDS took.
              if (added.ok) await hosts.world.ports.members.add(...asked);
              return added;
            },
          },
        }),
        hold: (_did, work) => work(async () => held),
        memberUser: async () => account,
        pdsOf: async () => new URL("https://pds.example"),
        checkSpaces: async () => (looked = true),
      },
      {
        start: (job: { run: typeof run }) => {
          ({ run } = job);
          return { enqueue: async () => undefined };
        },
      } as never,
    );
    const visit = run?.(A, stopping.signal);
    await reached;
    // Before anyone is let on to a list.
    expect(looked).toBe(true);
    await happens({ lose: () => void (held = false), stop: () => stopping.abort() });
    release();
    await visit;
    expect(writes).toEqual(admits ? ["com.atproto.memberspace.putMembers"] : []);
  },
);
