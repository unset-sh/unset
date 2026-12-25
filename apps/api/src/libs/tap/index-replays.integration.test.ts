// What the index holds after Tap sent the writes of a repo in another order than they were made: several of one
// revision, an old reading of the whole repo before, amid or after the live ones, and a PDS that is behind. Tap stands in, the members' PDS is a
// server on this machine, and Postgres and the queue are real. Each case runs with the separate indexer reading and the
// API confirming, and with the API doing both. Fails, never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { boundAtprotoFetch } from "../atproto/bounded-fetch.ts";
import { createNetGuard, libraryFetch } from "../egress/index.ts";
import type { Pool } from "../postgres/pool.ts";
import { createLeftRepos } from "../postgres/left-repos.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { type FakeTap, fakeTap } from "./tap.fake.ts";
import { createJobs, type Jobs } from "../valkey/jobs.ts";
import { PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createIndexReader } from "./index-reader.ts";
import { LOOK, LOOKS } from "./index-reads.ts";
import { createPublicIndex } from "./public-index.ts";

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password) throw new Error("this test needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const OTHER = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };
const pageFor = (visibility: string) => ({ $type: PAGE_COLLECTION, visibility });
/** In the order they were made: the first writes, an old reading of the repo, a delete, and what came after it. */
const [FIRST, READ, DELETED, LAST] = ["3n3nteahpxc2d", "3n3ntgxp46p2d", "3n3pfgfshrz2d", "3n3pfgfshrz2e"] as const;
const [EDITED, GONE, NEW] = ["3n3nteahpxc2a", "3n3nteahpxc2b", "3n3nteahpxc2c"] as const;
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const didOf = (at: number) => `did:plc:${"a".repeat(23)}${"bcdefghijklmnopqrstuvwxyz"[at]}`;

/** An account the index has before anything is read. */
const BEFORE = `did:plc:${"z".repeat(24)}`;

/** Looks for accounts due every second, so that no case waits for the ten of production but the one that is about them. */
const SOON = { cron: "* * * * * *", apartMs: 500 };

type Send = (did: string) => void;
let postgres: TestPostgres;
let database: string;
let indexer: Pool;
let backend: Pool;
let pds: ReturnType<typeof Bun.serve>;
let tap: FakeTap;
let jobs: Jobs;
/** What every member's repo has now, and the requests made for each. */
let has: Readonly<Record<string, string>>;
/** Whether it answers from before all that: the first writes, with the main page public or not there yet. */
let behind: false | "public" | "missing" = false;
let asked: Map<string, string[]>;
/** When each member's repo was first asked for. */
let askedAt: Map<string, number>;
const ends: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  indexer = await postgres.connectAs(database, "indexer", 2);
  backend = await postgres.connectAs(database, "backend", 4);
  pds = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname, searchParams } = new URL(request.url);
      const did = searchParams.get("did") ?? searchParams.get("repo") ?? "";
      if (!askedAt.has(did)) askedAt.set(did, performance.now());
      asked.set(did, [...(asked.get(did) ?? []), pathname.slice(pathname.lastIndexOf(".") + 1)]);
      if (pathname.endsWith("getLatestCommit")) return Response.json({ cid: CID, rev: behind ? FIRST : LAST });
      const there: typeof has = behind
        ? { [EDITED]: CID, [GONE]: CID, ...(behind === "public" ? { self: CID } : {}) }
        : has;
      const collection = searchParams.get("collection") ?? "";
      const at = (rkey: string) => ({
        uri: `at://${did}/${collection}/${rkey}`,
        cid: there[rkey],
        value: rkey === "self" ? pageFor(behind ? "public" : "owner-only") : CARD,
      });
      if (pathname.endsWith("getRecord")) {
        const rkey = searchParams.get("rkey") ?? "";
        return there[rkey] === undefined
          ? Response.json({ error: "RecordNotFound" }, { status: 400 })
          : Response.json(at(rkey));
      }
      const keys = Object.keys(there).filter((rkey) => (rkey === "self") === (collection === PAGE_COLLECTION));
      return Response.json({ records: keys.map(at) });
    },
  });
}, 60_000);
afterAll(() => Promise.all([postgres?.stop(), pds?.stop(true)]));
beforeEach(async () => {
  await postgres.sql(
    database,
    "DELETE FROM appview.record; DELETE FROM appview.comparison_due; DELETE FROM appview.page_change; DELETE FROM appview.deletion; DELETE FROM appview.left_repo",
  );
  tap = fakeTap();
  asked = new Map();
  askedAt = new Map();
  behind = false;
});
afterEach(async () => {
  await jobs.stop();
  for (const end of ends.splice(0)) await end();
  await tap.stop();
});

/**
 * `jobs`, whose passes over everyone end with `over`. The API makes two as it begins to read, and one that meets an
 * account half-way through its events has its newest records wait, which is right and not what is counted here.
 */
function withPasses(jobs: Jobs): { readonly jobs: Jobs; readonly over: () => Promise<void> } {
  let [underWay, ended] = [0, false];
  const start: Jobs["start"] = (job) =>
    jobs.start({
      ...job,
      run: async (id, signal) => {
        if (id !== "everyone") return job.run(id, signal);
        if (ended) return;
        underWay += 1;
        await job.run(id, signal).finally(() => (underWay -= 1));
      },
    });
  const over = () =>
    until(() => {
      ended = underWay === 0;
      return ended;
    });
  return { jobs: { ...jobs, start }, over };
}

const READERS = [{ reader: "the indexer" }, { reader: "the API" }] as const;
/** Starts what reads the channel, and the API, which asks PDSes for what is in doubt. */
async function start(reader: (typeof READERS)[number]["reader"], looks = SOON): Promise<void> {
  const guard = createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) });
  jobs = createJobs({
    valkey: { url: url ?? "", password: password ?? "", timeoutMs: 1_000 },
    log: silent,
    prefix: `test-${crypto.randomUUID()}`,
  });
  if (reader === "the API")
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
        VALUES ('${BEFORE}', '${CARD.$type}', '${EDITED}', '${CID}', '${FIRST}', '{}')`,
    );
  const login = await postgres.connectionAs(database, "indexer");
  const reads = {
    PG_HOST: login.hostname,
    PG_PORT: login.port,
    PG_DATABASE: database,
    PG_USER: "backend",
    PG_PASSWORD: new Secret("not used here"),
    PG_SSLMODE: "disable",
    PG_CONNECT_TIMEOUT_S: 5,
    PG_INDEXER_USER: login.username,
    PG_INDEXER_PASSWORD: new Secret(login.password),
    TAP_URL: tap.url.href,
    TAP_ADMIN_PASSWORD: new Secret("f".repeat(64)),
  };
  // Our own PDS, so every account may be read at once.
  const config = { INTERNAL_HOSTS: ["127.0.0.1"], ...(reader === "the API" ? reads : {}) };
  const publicRepos = { fetch: boundAtprotoFetch(libraryFetch(guard)), pdsOf: () => Promise.resolve(pds.url) };
  const passes = withPasses(jobs);
  const index = createPublicIndex(
    { config, log: silent, guard, pool: backend, publicRepos, covers: () => true } as never,
    passes.jobs,
    {
      looks,
    },
  );
  ends.push(async () => index?.stop());
  if (reader === "the indexer") {
    const lockPool = await postgres.connectAs(database, "indexer", 1);
    const separate = createIndexReader({ log: silent, guard, pool: indexer, lockPool, url: tap.url, password: "" });
    const stop = new AbortController();
    const running = separate.run(stop.signal);
    ends.push(async () => {
      stop.abort();
      await running;
      await lockPool.close();
    });
  }
  await until(() => tap.open() === 1);
  if (reader !== "the API") return;
  await until(() => asked.has(BEFORE));
  await passes.over();
}
const until = async (done: () => boolean | Promise<boolean>) => {
  const deadline = performance.now() + 40_000;
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error("it did not happen within 40 s");
    await Bun.sleep(20);
  }
};
const stored = () => until(() => tap.waiting() === 0);
/** Has every account that is due looked at now, and waits until none is left. */
async function looked(): Promise<void> {
  await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
  await until(async () => (await postgres.sql(database, "SELECT count(*) FROM appview.comparison_due")) === "0");
}
/** What the index holds of `did`: each record's key, content and, for a page, level, and whether nobody is shown it. */
const held = async (did: string): Promise<Record<string, string>> =>
  JSON.parse(
    await postgres.sql(
      database,
      `SELECT (coalesce(json_object_agg(rkey, coalesce(value->>'visibility', CASE cid WHEN '${CID}' THEN 'first' ELSE 'second' END)
        || CASE WHEN unconfirmed THEN ' unseen' ELSE '' END), '{}'))::text FROM appview.record WHERE did = '${did}'`,
    ),
  ) as Record<string, string>;
const write =
  (rkey: string, rev: string, cid = CID, live = true): Send =>
  (did) =>
    tap.write(did, rkey, rev, CARD, cid, live);
const page =
  (visibility: string, rev: string, live = true): Send =>
  (did) =>
    tap.write(did, "self", rev, pageFor(visibility), visibility === "public" ? CID : OTHER, live);
const deletes =
  (rkey: string, rev: string): Send =>
  (did) =>
    tap.delete(did, rkey, rev, CARD.$type);
function orders<T>(of: readonly T[]): T[][] {
  if (of.length < 2) return [[...of]];
  return of.flatMap((first, at) => orders(of.toSpliced(at, 1)).map((rest) => [first, ...rest]));
}

describe.each(READERS)("with $reader reading", ({ reader }) => {
  test("a delete, a new card and an edit of one revision end the same in every order, sent once or again", async () => {
    has = { [EDITED]: OTHER, [NEW]: CID };
    await start(reader);
    const before = [write(EDITED, FIRST), write(GONE, FIRST)];
    // The PDS has no card at GONE, so one written there in the same commit was gone again at its end.
    const commit = [deletes(GONE, DELETED), write(GONE, DELETED), write(NEW, DELETED), write(EDITED, DELETED, OTHER)];
    // Once, once more from the beginning, or the first writes again without the delete, as when a repo is read anew.
    const again = (order: Send[]) => [[], [...before, ...order], before];
    const sent = orders(commit).map((order, at) => [...before, ...order, ...(again(order)[at % 3] ?? [])]);
    const dids = sent.map((_, at) => didOf(at));
    for (const [at, sends] of sent.entries()) for (const send of sends) send(didOf(at));
    await stored();
    // Until its PDS was asked nobody is shown the deleted card.
    for (const did of dids) expect([undefined, "first unseen"]).toContain((await held(did))[GONE]);
    const doubted: string[] = [];
    for (const did of dids) if ((await held(did))[GONE] !== undefined) doubted.push(did);
    expect(doubted.length).toBeGreaterThan(0);
    await looked();
    for (const did of dids) expect(await held(did)).toEqual({ [EDITED]: "second", [NEW]: "first" });
    // Its PDS said at LAST that the card is gone, so one written there after the delete and up to then is gone as well.
    for (const did of doubted) write(GONE, LAST)(did);
    await stored();
    for (const did of doubted) expect((await held(did))[GONE]).toBe("first unseen");
  }, 90_000);

  test("an old reading of the whole repo changes nothing in the end, whether it comes before, amid or after", async () => {
    has = { [EDITED]: OTHER, [NEW]: CID, self: OTHER };
    await start(reader);
    const old = [write(EDITED, READ, CID, false), write(GONE, READ, CID, false), page("public", READ, false)];
    const live = [write(EDITED, FIRST), write(GONE, FIRST), page("public", FIRST), deletes(GONE, DELETED)];
    const later = [write(EDITED, LAST, OTHER), write(NEW, LAST), page("owner-only", LAST)];
    const sent = [
      [...old, ...live, ...later],
      [...live, ...old, ...later],
      [...live, ...later, ...old],
      // Tap held back what came in meanwhile, and sends it once more behind the old reading.
      [...live, ...later, ...old, ...live, ...later],
    ];
    for (const [at, sends] of sent.entries()) for (const send of sends) send(didOf(at));
    await stored();
    for (const at of sent.keys()) {
      const now = await held(didOf(at));
      expect(now).toMatchObject({ [EDITED]: "second", [NEW]: "first", self: "owner-only" });
      expect([undefined, "first unseen"]).toContain(now[GONE]);
    }
    await looked();
    for (const at of sent.keys())
      expect(await held(didOf(at))).toEqual({ [EDITED]: "second", [NEW]: "first", self: "owner-only" });
  }, 60_000);

  test("of a member who came back, all up to where Tap has read their repo waits, in every order", async () => {
    has = { [EDITED]: OTHER, [NEW]: CID };
    // More members than one look takes. With the API reading, the looks are as far apart as in production; for the
    // indexer's, index-confirmation.integration.test.ts has them so.
    const real = reader === "the API";
    await start(reader, real ? LOOKS : SOON);
    const sent = orders([write(EDITED, FIRST), write(GONE, FIRST), write(NEW, DELETED), write(EDITED, DELETED, OTHER)]);
    const left = createLeftRepos(indexer);
    for (const at of sent.keys()) {
      const did = didOf(at);
      const leftAt = await postgres.sql(
        database,
        `INSERT INTO appview.left_repo (did, added_at) VALUES ('${did}', now()) RETURNING left_at::text`,
      );
      await left.followed({ did, leftAt }, DELETED);
    }
    expect(await postgres.sql(database, "SELECT count(*) FROM appview.deletion")).toBe(String(sent.length));
    for (const [at, sends] of sent.entries()) for (const send of sends) send(didOf(at));
    await stored();
    for (const at of sent.keys())
      expect(await held(didOf(at))).toEqual({
        [EDITED]: "second unseen",
        [GONE]: "first unseen",
        [NEW]: "first unseen",
      });
    await looked();
    for (const at of sent.keys()) expect(await held(didOf(at))).toEqual({ [EDITED]: "second", [NEW]: "first" });
    if (!real) return;
    const began = [...sent.keys()].map((at) => askedAt.get(didOf(at)) ?? Number.NaN);
    for (const from of began)
      expect(began.filter((at) => at >= from && at < from + 8_000).length).toBeLessThanOrEqual(LOOK);
    expect(Math.max(...began) - Math.min(...began)).toBeGreaterThan(8_000);
  }, 90_000);

  test.each(["public", "missing"] as const)(
    "an older state of a repo shows no deleted card and gives no page to more people: page %s",
    async (earlier) => {
      has = { [EDITED]: OTHER, [NEW]: CID, self: OTHER };
      behind = earlier;
      await start(reader);
      const did = didOf(0);
      const live = [write(EDITED, FIRST), write(GONE, FIRST), page("public", FIRST), deletes(GONE, DELETED)];
      for (const send of [...live, write(EDITED, LAST, OTHER), page("owner-only", LAST), write(GONE, FIRST)]) send(did);
      await stored();
      // What came within the last hour is never held against a PDS that is behind it.
      await postgres.sql(database, "UPDATE appview.record SET indexed_at = now() - interval '2 hours'");
      await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
      // Once it was asked and the answer was used, the account is due again later, or no more.
      await until(async () => {
        const due = "SELECT count(*) FROM appview.comparison_due WHERE due_at <= now()";
        return asked.has(did) && (await postgres.sql(database, due)) === "0";
      });
      const now = await held(did);
      expect(now).toMatchObject({ [EDITED]: "second", self: "owner-only" });
      expect([undefined, "first unseen"]).toContain(now[GONE]);
      behind = false;
      write(NEW, LAST)(did);
      await stored();
      await looked();
      expect(await held(did)).toEqual({ [EDITED]: "second", [NEW]: "first", self: "owner-only" });
    },
    90_000,
  );

  test("a PDS is asked nothing for ordinary writes, and once for a card in doubt, however often it is sent", async () => {
    has = { [EDITED]: OTHER, [NEW]: CID };
    await start(reader);
    const [ordinary, first, late] = [didOf(0), didOf(1), didOf(2)];
    for (const send of [write(EDITED, FIRST), write(GONE, READ), write(EDITED, READ, OTHER)]) send(ordinary);
    for (const send of [deletes(GONE, DELETED), write(NEW, LAST)]) send(ordinary);
    for (const send of [write(EDITED, READ, OTHER, false), write(NEW, READ, CID, false)]) send(first);
    for (const send of [write(NEW, FIRST), deletes(GONE, DELETED)]) send(late);
    for (let times = 0; times < 20; times++) write(GONE, FIRST)(late);
    await stored();
    await looked();
    expect(asked.get(ordinary)).toBeUndefined();
    // Reading the whole index of an account, its first time too, is the comparison's, and a deletion is known by it alone.
    const whole = ["getLatestCommit", "listRecords", "getLatestCommit"];
    expect(asked.get(first)).toEqual(reader === "the API" ? whole : undefined);
    expect(asked.get(late)).toEqual(reader === "the API" ? whole : ["getLatestCommit", "getRecord", "getLatestCommit"]);
  }, 60_000);
});
