// What members whose data servers never answer may hold up for everyone else: no follow, no block, no bookmark and no
// change of preferences of a member whose server does answer. Through the wiring and the pools the API really builds,
// over real Postgres; the members' data servers stand in. Fails, never skips, without Postgres.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createChatBlocks, type Localpart } from "../domains/chat/account.ts";
import { createPdsCall } from "../libs/atproto/pds/pds-call.ts";
import { sessionOver } from "../libs/atproto/pds/test-session.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { LockNamespace, queuesFor, takePlace } from "../libs/postgres/lock.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { parseTarget } from "../modules/bookmarks/targets.ts";
import { createLogger } from "../shared/log/index.ts";
import { CHANGE_MS, changeTime, inChangeTime } from "../shared/change-time.ts";
import type { Did } from "../shared/identity/index.ts";
import { wireBookmarks } from "./bookmarks.ts";
import { wireGraph } from "./graph.ts";
import { memberTurns } from "./member-turns.ts";
import { silent } from "./test-member-grants.ts";
import { servers } from "./test-member-servers.ts";

const OURS = "https://ours.example";
const member = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
const [ME, ELSE, THIRD, FOURTH, FRIEND] = ["a", "b", "c", "d", "e"].map(member) as [Did, Did, Did, Did, Did];
/** On a server that is not ours and does answer. */
const ELSEWHERE = member("r");
/** More than any lock pool has connections. */
const SLOW = ["f", "g", "h", "i", "j", "k"].map(member);
/** Nobody whose server answers waits longer than this. */
const SOON_MS = 2_000;
const TARGET = parseTarget("https://example.org/");
if (TARGET === null) throw new Error("not a target");

let postgres: TestPostgres;
let database: Database;
let name: string;
let world: ReturnType<typeof servers>;
/** Where each slow member's repo is. */
let slowAt: (did: Did) => string;
/** Whose servers were asked and have not answered. */
let hanging: Set<Did>;
/** Whether the slow members' servers answer for now. */
let awake: boolean;
let over: AbortController;

beforeAll(async () => {
  postgres = await startTestPostgres();
}, 60_000);
beforeEach(async () => {
  name = await postgres.migratedDatabase();
  const connection = await postgres.connectionAs(name, "backend");
  database = createDatabase(
    {
      PG_HOST: connection.hostname,
      PG_PORT: connection.port,
      PG_DATABASE: connection.database,
      PG_USER: connection.username,
      PG_PASSWORD: { reveal: () => connection.password },
      PG_SSLMODE: "disable",
      PG_POOL_MAX: 4,
      LOCK_POOL_MAX: 3,
      PG_CONNECT_TIMEOUT_S: 5,
    } as unknown as Parameters<typeof createDatabase>[0],
    silent,
  );
  world = servers();
  hanging = new Set();
  awake = false;
  over = new AbortController();
  slowAt = (did) => `https://${did.slice(-1)}.example`;
  const sessions = [...SLOW, FRIEND].map((did) => `('${did}', 's1.k1.x', 'k1', now())`);
  await postgres.sql(
    name,
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ${sessions.join()}`,
  );
}, 30_000);
afterEach(async () => {
  over.abort(new Error("test over"));
  const { ready: _, ...pools } = database;
  await Promise.all(Object.values(pools).map((pool) => pool.close({ timeout: 0 })));
});
afterAll(() => postgres?.stop());

/** What a server that never answers comes to. */
const noAnswer = (init: RequestInit) =>
  new Promise<never>((_, reject) => {
    const gone = () => reject(new Error("no answer"));
    init.signal?.addEventListener("abort", gone, { once: true });
    over.signal.addEventListener("abort", gone, { once: true });
  });

/** One copy of the API, as far as a member's graph, preferences and bookmarks go. */
function api(ignore = () => Promise.resolve(true), log = silent) {
  const { pdsCall } = createPdsCall({
    client: {
      restore: async (did) =>
        sessionOver((at, init) => {
          if (awake || !SLOW.includes(did as Did)) return world.answer(did as Did, at, init);
          hanging.add(did as Did);
          return noAnswer(init);
        }),
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => true,
    log: silent,
  });
  const stores = {
    ...database,
    config: { WEB_ORIGIN: "http://127.0.0.1:8080", SIGN_UP_SERVER: OURS },
    log,
    pdsCall,
    guard: createNetGuard({ internalHosts: [], allowLoopback: false, commit: "a".repeat(40) }),
    queueValkey: undefined,
    notificationStore: {},
    memberUser: async () => null,
    publicProfiles: { hasProfile: async () => "yes" },
    identity: {
      handleOf: async () => ({ status: "unknown" }),
      pdsOf: async (did: Did) =>
        new URL(SLOW.includes(did) ? slowAt(did) : did === ELSEWHERE ? "https://third.example" : OURS),
      resolve: async () => Promise.reject(new Error("no directory")),
    },
  } as never;
  let visit: (did: string, signal: AbortSignal) => Promise<unknown> = () => Promise.reject(new Error("no job"));
  const { graph, routes } = wireGraph(
    stores,
    createChatBlocks({ find: async (did) => ({ localpart: did.slice(-24) as Localpart, state: "ready" }) }, { ignore }),
    {
      start: (job: { run: typeof visit }) => {
        visit = job.run;
        return { enqueue: async () => undefined };
      },
    } as never,
  );
  return {
    graph,
    preferences: routes.preferences,
    bookmarks: wireBookmarks(stores),
    visit: (did: Did, signal: AbortSignal) => visit(did, signal),
  };
}

/** What `work` answers, and after how many ms. */
async function timed<T>(work: Promise<T>) {
  const start = performance.now();
  const answer = await work;
  return { answer, ms: Math.round(performance.now() - start) };
}
const DONE = { ok: true };

/** Lets everybody ask who is stuck behind a server that does not answer, and gives the first of them time to get there. */
async function stuck(works: readonly Promise<unknown>[], reached: number) {
  void Promise.allSettled(works);
  while (hanging.size < reached) await Bun.sleep(10);
  await Bun.sleep(200);
}

describe.each([
  { where: "each on a server of their own", at: (did: Did) => `https://${did.slice(-1)}.example` },
  { where: "all on one server", at: () => "https://one.example" },
])("members whose servers never answer, $where", ({ at }) => {
  test("keep nobody else from following, blocking, saving a bookmark or changing a preference", async () => {
    slowAt = at;
    const on = api();
    const slow = SLOW.map((did) => timed(on.graph.mute(did, FRIEND, true)));
    await stuck([...slow, ...SLOW.map((did) => on.bookmarks.save(did, TARGET))], 1);
    const others = await Promise.all([
      timed(on.graph.ask(ME, FRIEND, "follow")),
      timed(on.graph.block(ELSE, FRIEND)),
      timed(on.bookmarks.save(THIRD, TARGET)),
      timed(on.preferences.edit(FOURTH, { publicFollows: true })),
    ]);
    for (const { answer } of others) expect(answer).toMatchObject(DONE);
    // Finished at once, not left to the graph job.
    expect(others[1].answer).toEqual({ ok: true, value: { waiting: false } });
    expect(Math.max(...others.map(({ ms }) => ms))).toBeLessThan(SOON_MS);

    const [first, ...rest] = (await Promise.all(slow)).toSorted((a, b) => b.ms - a.ms);
    // One of them had the place, and its change ended with its time, tries again included.
    expect(first).toMatchObject({ answer: { ok: false, failure: "pds_unreachable" } });
    expect(first?.ms).toBeLessThan(CHANGE_MS + SOON_MS);
    for (const { answer, ms } of rest) {
      expect(answer).toEqual({ ok: false, failure: "busy" });
      expect(ms).toBeLessThan(3_000 + SOON_MS);
    }
  }, 90_000);
});

test.each([
  ["ours", ELSE],
  ["another", ELSEWHERE],
])(
  "the last place is for a block or removal by a member on any server: %s",
  async (_whose, blocker) => {
    const on = api();
    const FANS = ["l", "m"].map(member) as [Did, Did];
    // On our server, so these two may take all places but the last; their writes do not arrive for now.
    const holds = world.hold("com.atproto.space.applyWrites");
    const first = on.graph.ask(FANS[0], FRIEND, "follow");
    await holds.left;
    const second = world.hold("com.atproto.space.applyWrites");
    const next = on.graph.ask(FANS[1], FRIEND, "follow");
    await second.left;
    const follow = timed(on.graph.ask(ME, FRIEND, "follow"));
    const block = await timed(on.graph.block(blocker, FRIEND));
    expect(block.answer).toEqual({ ok: true, value: { waiting: false } });
    expect(block.ms).toBeLessThan(SOON_MS);
    expect((await follow).answer).toEqual({ ok: false, failure: "busy" });
    expect(world.listOf(FRIEND, "sh.unset.space.followers")).not.toContain(ME);
    holds.arrive();
    second.arrive();
    expect(await Promise.all([first, next])).toEqual([
      { ok: true, value: { state: "accepted" } },
      { ok: true, value: { state: "accepted" } },
    ]);
  },
  30_000,
);

test("what chat did not take of a block is on record, and the graph job's visit has chat take it", async () => {
  let takes = false;
  const asked: boolean[] = [];
  const on = api(async () => {
    asked.push(takes);
    return takes;
  });
  expect(await on.graph.block(FRIEND, ELSE)).toEqual({ ok: true, value: { waiting: true } });
  const left = () =>
    postgres.sql(name, `SELECT concat(action, ' ', attempt) FROM app.access_ended WHERE actor = '${FRIEND}'`);
  expect(await left()).toBe("block §last");
  takes = true;
  await postgres.sql(name, `UPDATE app.graph_due SET due_at = now() WHERE did = '${FRIEND}'`);
  await on.visit(FRIEND, new AbortController().signal);
  expect(asked).toEqual([false, true]);
  expect(await left()).toBe("");
}, 30_000);

test("a preference that is saved and then published has one time for both", async () => {
  const { preferences } = api();
  const ends: (number | undefined)[] = [];
  const { answer } = world;
  world.answer = (...asked) => {
    ends.push(changeTime()?.deadlineAt);
    return answer(...asked);
  };
  expect(await preferences.edit(ME, { publicFollows: true })).toMatchObject(DONE);
  expect(ends.length).toBeGreaterThan(2);
  expect(typeof ends[0]).toBe("number");
  expect(new Set(ends).size).toBe(1);
});

test("where a member's repo is, is looked for no longer than their change has left", async () => {
  const turn = memberTurns({
    log: silent,
    config: { SIGN_UP_SERVER: OURS },
    identity: { pdsOf: () => new Promise(() => undefined) },
  } as never)(database.memberServerLockPool, LockNamespace.bookmarks);
  const { ms } = await timed(
    inChangeTime(async () => {
      const ran = turn(
        ME,
        async () => undefined,
        () => undefined,
      );
      await expect(ran).rejects.toThrow("lock.timeout");
    }, 200),
  );
  expect(ms).toBeLessThan(1_500);
});

test("visits of the graph job to members whose servers never answer leave places, and end when the job is stopped", async () => {
  const on = api();
  const stop = new AbortController();
  const [one, two] = SLOW as [Did, Did];
  await postgres.sql(
    name,
    `INSERT INTO app.graph_due (did, due_at, owed_since) VALUES ('${one}', now(), now()), ('${two}', now(), now())`,
  );
  const visits = [one, two].map((did) => on.visit(did, stop.signal));
  while (hanging.size < 2) await Bun.sleep(10);
  // A third member with a slow server takes what members on other servers may have.
  void on.bookmarks.save(SLOW[2] as Did, TARGET).catch(() => undefined);
  await Bun.sleep(200);
  const saved = await timed(on.bookmarks.save(THIRD, TARGET));
  expect(saved.answer).toMatchObject(DONE);
  expect(saved.ms).toBeLessThan(SOON_MS);
  stop.abort(new Error("stopping"));
  expect((await timed(Promise.all(visits))).ms).toBeLessThan(SOON_MS);
}, 60_000);

test("a visit of the graph job never takes the last place, though the member's server is ours", async () => {
  const on = api();
  const { connections } = queuesFor(database.memberServerLockPool);
  const taken = await Promise.all([1, 2, 3].map(() => takePlace(connections, 1_000)));
  await postgres.sql(name, `INSERT INTO app.graph_due (did, due_at, owed_since) VALUES ('${FRIEND}', now(), now())`);
  let asked = false;
  world.hold(() => {
    asked = true;
    return false;
  });
  const visit = on.visit(FRIEND, new AbortController().signal);
  await Bun.sleep(300);
  expect(asked).toBe(false);
  expect((await timed(on.bookmarks.save(THIRD, TARGET))).ms).toBeLessThan(SOON_MS);
  for (const leave of taken) leave();
  await visit;
  expect(asked).toBe(true);
}, 30_000);

test("one server that never answers does not keep members on a third server from saving a bookmark", async () => {
  slowAt = () => "https://one.example";
  const on = api();
  await stuck(
    SLOW.map((did) => on.bookmarks.save(did, TARGET)),
    1,
  );
  const { answer, ms } = await timed(on.bookmarks.save(ELSEWHERE, TARGET));
  expect(answer).toMatchObject(DONE);
  expect(ms).toBeLessThan(SOON_MS);
}, 60_000);

test("members who follow people on servers that never answer keep nobody else from following or blocking", async () => {
  const on = api();
  const fans = ["l", "m", "n", "o", "p", "q"].map(member);
  await stuck(
    fans.map((fan, i) => on.graph.ask(fan, SLOW[i] as Did, "follow")),
    1,
  );
  const others = await Promise.all([timed(on.graph.ask(ME, FRIEND, "follow")), timed(on.graph.block(ELSE, FRIEND))]);
  for (const { answer } of others) expect(answer).toMatchObject(DONE);
  expect(Math.max(...others.map(({ ms }) => ms))).toBeLessThan(SOON_MS);
}, 90_000);

test("a look at whether an account is active that fails is logged, without naming anybody", async () => {
  const lines: string[] = [];
  const log = createLogger({ service: "api", commit: "test", env: "test", write: (line) => void lines.push(line) });
  const on = api(undefined, log);
  await postgres.sql(name, "ALTER TABLE appview.account RENAME TO account_away");
  try {
    expect((await on.graph.ask(ME, FRIEND, "follow")).ok).toBe(false);
  } finally {
    await postgres.sql(name, "ALTER TABLE appview.account_away RENAME TO account");
  }
  expect(lines.join()).toContain("graph.account_check_failed");
  for (const did of [ME, FRIEND]) expect(lines.join()).not.toContain(did);
});

type Ends = (on: ReturnType<typeof api>, me: Did, other: Did) => Promise<unknown>;
const unfriends: Ends = (on, me, other) => on.graph.end(me, other, "friend");
const ONE = () => "https://one.example";
describe.each<[string, (did: Did) => string, Ends]>([
  ["unfollow people on one server", ONE, (on, me, other) => on.graph.end(me, other, "follow")],
  ["unfriend people on one server", ONE, unfriends],
  ["unfriend people, each on a server of their own", (did) => `https://${did.slice(-1)}.example`, unfriends],
  ["take followers off who are on one server", ONE, (on, me, other) => on.graph.removeFollower(me, other)],
  ["block people on one server", ONE, (on, me, other) => on.graph.block(me, other)],
])("members who %s that never answers", (_what, at, ends) => {
  test("keep nobody else's block waiting, and are done themselves", async () => {
    slowAt = at;
    awake = true;
    const on = api();
    const pairs = ["l", "m", "n"].map((letter, i) => [member(letter), SLOW[i] as Did] as const);
    for (const [me, other] of pairs) {
      await postgres.sql(
        name,
        `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${me}', 's1.k1.x', 'k1', now())`,
      );
      expect(await on.graph.ask(me, other, "follow")).toMatchObject(DONE);
      expect(await on.graph.ask(other, me, "follow")).toMatchObject(DONE);
      for (const [one, two] of [
        [me, other],
        [other, me],
      ] as const)
        world.write(one, "sh.unset.space.private", `sh.unset.graph.friend/${two}`, {
          $type: "sh.unset.graph.friend",
          subject: two,
          state: "accepted",
          requestId: `r${me.slice(-1)}`,
          createdAt: new Date().toISOString(),
        });
    }
    awake = false;
    // A member's own server tells the one an inbox is on of each write there, and answers after that.
    const { answer } = world;
    let asked = 0;
    world.answer = (caller, at, init) => {
      if (!JSON.stringify([at.searchParams.get("space"), init.body]).match(/at:space\/did:plc:([f-k])\1/))
        return answer(caller, at, init);
      asked += 1;
      return noAnswer(init);
    };
    const removals = pairs.map(([me, other]) => timed(ends(on, me, other)));
    while (asked + hanging.size === 0) await Bun.sleep(5);
    await Bun.sleep(300);
    const block = await timed(on.graph.block(ELSE, FRIEND));
    expect(block.answer).toEqual({ ok: true, value: { waiting: false } });
    expect(block.ms).toBeLessThan(SOON_MS);
    // Whoever cannot be told yet is left to the graph job.
    for (const { answer } of await Promise.all(removals)) expect(answer).toMatchObject(DONE);
  }, 90_000);
});
