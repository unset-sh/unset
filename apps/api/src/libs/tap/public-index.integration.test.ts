// The index as the API keeps it while another process reads Tap's channel, over real Postgres and the real queue, with
// the PDS a server on this machine. Fails, never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Secret } from "@unset-sh/server-kit";
import { boundAtprotoFetch } from "../atproto/bounded-fetch.ts";
import { createNetGuard, libraryFetch } from "../egress/index.ts";
import { createIndexWriter } from "../postgres/appview-ingest.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import type { TapEvent } from "./event.ts";
import { fakeTap } from "./tap.fake.ts";
import { createJobs } from "../valkey/jobs.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createIndexReader } from "./index-reader.ts";
import { createPublicIndex } from "./public-index.ts";

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password) throw new Error("this test needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const DID = `did:plc:${"a".repeat(24)}`;
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };
const PAGE = { $type: "sh.unset.actor.page", visibility: "public" };
const [KEPT, UNSEEN, REPLAYED, MISSED] = ["3n3nteahpxc2a", "3n3nteahpxc2b", "3n3nteahpxc2c", "self"];
const [WRITTEN, DELETED, NOW] = ["3n3nteahpxc2d", "3n3nteahpxc2e", "3n3pfgfshrz2d"];
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };

let postgres: TestPostgres;
let pds: ReturnType<typeof Bun.serve>;
/** The cards the member's repo has now. */
let cards = [KEPT];
beforeAll(async () => {
  postgres = await startTestPostgres();
  // The member's repo as it is now: a card, and a page Tap never sent.
  pds = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname.endsWith("getLatestCommit")) return Response.json({ cid: CID, rev: NOW });
      const collection = searchParams.get("collection");
      const has = { [CARD.$type]: { rkeys: cards, value: CARD }, [PAGE.$type]: { rkeys: [MISSED], value: PAGE } };
      const { rkeys, value } = has[collection ?? ""] ?? { rkeys: [], value: undefined };
      return Response.json({
        records: rkeys.map((rkey) => ({ uri: `at://${DID}/${collection}/${rkey}`, cid: CID, value })),
      });
    },
  });
}, 60_000);
afterAll(() => Promise.all([postgres?.stop(), pds?.stop(true)]));

const event = (rkey: string, rev: string, write: Extract<TapEvent, { type: "record" }>["write"]): TapEvent => ({
  id: 1,
  type: "record",
  did: DID,
  collection: CARD.$type,
  rkey,
  rev,
  write,
});
const create = (rkey: string) => event(rkey, WRITTEN, { action: "create", cid: CID, value: CARD });

test("what Tap never reported, or sent an older version of, is made good though another process reads", async () => {
  const database = await postgres.migratedDatabase();
  const pool = await postgres.connectAs(database, "indexer", 2);
  const { apply } = await createIndexWriter(pool).takeTurn(() => Promise.resolve(true));
  for (const rkey of [KEPT, UNSEEN, REPLAYED]) await apply(create(rkey));
  await apply(event(REPLAYED, DELETED, { action: "delete" }));
  await apply(create(REPLAYED));

  // A member of ours, so a type of which the index has nothing is looked for as well.
  await postgres.sql(
    database,
    `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
      VALUES ('', encode(sha256('a'), 'hex') || '@did.invalid', false) RETURNING id)
      INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${DID}', 'atproto', id, now() FROM u`,
  );

  const requests = await postgres.connectAs(database, "backend", 2);
  const login = await postgres.connectionAs(database, "indexer");
  const jobs = createJobs({
    valkey: { url, password, timeoutMs: 1_000 },
    log: silent,
    prefix: `test-${crypto.randomUUID()}`,
  });
  const guard = createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) });
  // The process src/indexer.ts in the API's place.
  const tap = fakeTap();
  const lockPool = await postgres.connectAs(database, "indexer", 1);
  const reader = createIndexReader({ log: silent, guard, pool, lockPool, url: tap.url, password: "", leftEveryMs: 50 });
  const stop = new AbortController();
  const reading = reader.run(stop.signal);
  const index = createPublicIndex(
    {
      config: {
        INTERNAL_HOSTS: [],
        PG_HOST: login.hostname,
        PG_PORT: login.port,
        PG_DATABASE: database,
        PG_USER: "backend",
        PG_PASSWORD: new Secret("not used here"),
        PG_SSLMODE: "disable",
        PG_CONNECT_TIMEOUT_S: 5,
        PG_INDEXER_USER: login.username,
        PG_INDEXER_PASSWORD: new Secret(login.password),
      },
      log: silent,
      pool: requests,
      guard,
      publicRepos: { fetch: boundAtprotoFetch(libraryFetch(guard)), pdsOf: () => Promise.resolve(pds.url) },
      covers: () => true,
    } as never,
    jobs,
  );
  const left = () => postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record");
  const until = async (done: () => boolean | Promise<boolean>) => {
    const deadline = performance.now() + 15_000;
    while (!(await done()) && performance.now() < deadline) await Bun.sleep(20);
  };
  try {
    await until(async () => (await left()) === KEPT);
    expect(await left()).toBe(KEPT);
    expect(await index?.counts()).toEqual({});
    // Tap is to send the missed one, by reading the repo from the start.
    await until(() => tap.told.length >= 2);
    expect(tap.told).toEqual([`remove ${DID}`, `add ${DID}`]);
    tap.write(DID, MISSED, NOW, PAGE, CID, false);
    await until(async () => (await left()) === `${KEPT},${MISSED}`);
    expect(await left()).toBe(`${KEPT},${MISSED}`);
  } finally {
    stop.abort();
    await reading;
    await jobs.stop();
    await index?.stop();
    await Promise.all([pool.close(), lockPool.close(), requests.close(), tap.stop()]);
  }
}, 60_000);

test("a card deleted while Tap was away for a moment goes once Tap is back, though Tap never says so", async () => {
  cards = [KEPT, UNSEEN];
  const database = await postgres.migratedDatabase();
  const requests = await postgres.connectAs(database, "backend", 2);
  const login = await postgres.connectionAs(database, "indexer");
  const tap = fakeTap();
  for (const rkey of cards) tap.write(DID, rkey, WRITTEN, CARD, CID);
  const jobs = createJobs({
    valkey: { url, password, timeoutMs: 1_000 },
    log: silent,
    prefix: `test-${crypto.randomUUID()}`,
  });
  const lines: string[] = [];
  const guard = createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) });
  const index = createPublicIndex(
    {
      config: {
        INTERNAL_HOSTS: [],
        TAP_URL: tap.url.href,
        TAP_ADMIN_PASSWORD: new Secret("a".repeat(64)),
        PG_HOST: login.hostname,
        PG_PORT: login.port,
        PG_DATABASE: database,
        PG_USER: "backend",
        PG_PASSWORD: new Secret("not used here"),
        PG_SSLMODE: "disable",
        PG_CONNECT_TIMEOUT_S: 5,
        PG_INDEXER_USER: login.username,
        PG_INDEXER_PASSWORD: new Secret(login.password),
      },
      log: { ...silent, info: (event: string) => void lines.push(event) },
      pool: requests,
      guard,
      publicRepos: { fetch: boundAtprotoFetch(libraryFetch(guard)), pdsOf: () => Promise.resolve(pds.url) },
      covers: () => true,
    } as never,
    jobs,
    { apartMs: 0, looks: { cron: "* * * * * *", apartMs: 500 } },
  );
  const has = () => postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record");
  const until = async (done: () => boolean | Promise<boolean>) => {
    const deadline = performance.now() + 15_000;
    while (!(await done()) && performance.now() < deadline) await Bun.sleep(20);
  };
  try {
    await until(async () => (await has()) === `${KEPT},${UNSEEN}`);
    // The pass at the start is over, and the one that the first opening asked for: a look each second begins it.
    await until(() => lines.includes("index.pass_done"));
    await Bun.sleep(4_000);
    expect(await has()).toBe(`${KEPT},${UNSEEN}`);
    cards = [KEPT];
    tap.drop();
    await until(async () => (await has()) === KEPT);
    expect(await has()).toBe(KEPT);
    expect(lines).toContain("index.corrected");
  } finally {
    cards = [KEPT];
    await jobs.stop();
    await index?.stop();
    await Promise.all([requests.close(), tap.stop()]);
  }
}, 60_000);
