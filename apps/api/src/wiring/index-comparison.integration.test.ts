// The comparison of the index with members' PDSes as it runs: over real Postgres and the real queue, with the PDSes
// standing in. What a comparison changes in the index is in libs/postgres/appview-ingest.integration.test.ts. Fails,
// never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createIndexWriter } from "../libs/postgres/appview-ingest.ts";
import type { PublicRepos } from "../libs/atproto/pds/page-store.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { storedUnder } from "../libs/valkey/test-stored.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import type { Logger } from "../shared/log/index.ts";
import { createIndexComparison, wireIndexComparison } from "./index-comparison.ts";

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password) throw new Error("this test needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const [ADA, BEA, CAT] = ["a", "b", "c"].map((each) => parseDid(`did:plc:${each.repeat(24)}`) as Did) as [Did, Did, Did];
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const [OLD, NOW, NEXT] = ["3n3nteahpxc2d", "3n3pfgfshrz2d", "3n3pfgfshrz2e"];
const [KEPT, GONE] = ["3n3nteahpxc2a", "3n3nteahpxc2b"];
const PAGE = { $type: PAGE_COLLECTION, visibility: "public" };
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "indexer", 2);
}, 60_000);
afterAll(() => postgres?.stop());
afterEach(() => postgres.sql(database, "DELETE FROM appview.record; DELETE FROM appview.account"));

/** Whose page the page job is asked to look at. */
let doubted: Did[] = [];
beforeEach(() => void (doubted = []));
const doubt = async (did: Did) => void doubted.push(did);

/** `dids` in the index, each with a card its PDS still has and one it deleted. */
async function indexed(...dids: Did[]) {
  const writer = createIndexWriter(pool);
  const { apply } = await writer.takeTurn(async () => true);
  for (const did of dids)
    for (const rkey of [KEPT, GONE])
      await apply({
        id: 1,
        type: "record",
        did,
        collection: CARD.$type,
        rkey,
        rev: OLD,
        write: { action: "create", cid: CID, value: CARD },
      });
  return writer;
}
const left = (did: Did) =>
  postgres.sql(database, `SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record WHERE did = '${did}'`);

/** Every member's PDS: it has the kept card alone, and the page. `revs`, when given, are its next answers for the repo's revision. */
function pds({ revs = [], away = [] }: { revs?: string[]; away?: Did[] } = {}) {
  const asked: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
    const did = (searchParams.get("did") ?? searchParams.get("repo")) as Did;
    asked.push(did);
    if (away.includes(did)) return new Response(null, { status: 502 });
    if (pathname.endsWith("getLatestCommit")) return Response.json({ cid: CID, rev: revs.shift() ?? NOW });
    const has =
      searchParams.get("collection") === PAGE_COLLECTION ? { rkey: "self", value: PAGE } : { rkey: KEPT, value: CARD };
    return Response.json({
      records: [{ uri: `at://${did}/${has.value.$type}/${has.rkey}`, cid: CID, value: has.value }],
    });
  };
  return { asked, publicRepos: { fetch, pdsOf: async () => new URL("https://pds.example") } };
}
function logged() {
  const lines: [string, unknown][] = [];
  const line = (event: string, fields?: unknown) => void lines.push([event, fields]);
  return { lines, log: { info: line, warn: line, error: line, logError: () => {} } as Logger };
}

test("a repo written to while it is read is read again, and its deleted card goes", async () => {
  const { lines, log } = logged();
  const { publicRepos } = pds({ revs: [NOW, NEXT] });
  await createIndexComparison({ log, writer: await indexed(ADA), publicRepos, doubt })(
    ADA,
    new AbortController().signal,
  );
  expect(await left(ADA)).toBe(KEPT);
  expect(lines).toEqual([["index.corrected", { count: 1 }]]);
  expect(doubted).toEqual([]);
});

test("a PDS that does not answer changes nothing, and nor does one nobody can find", async () => {
  const { lines, log } = logged();
  const writer = await indexed(ADA);
  const { publicRepos } = pds({ away: [ADA] });
  const signal = new AbortController().signal;
  await createIndexComparison({ log, writer, publicRepos, doubt })(ADA, signal);
  const pdsOf = () => Promise.reject(new Error("no such account"));
  await createIndexComparison({ log, writer, publicRepos: { ...publicRepos, pdsOf }, doubt })(ADA, signal);
  expect(await left(ADA)).toBe(`${KEPT},${GONE}`);
  const failed: [string, unknown] = ["index.compare_failed", { reason: "unavailable" }];
  expect(lines).toEqual([failed, failed]);
  // What the index has of their page may be from before what Tap missed.
  expect(doubted).toEqual([ADA, ADA]);
});

test("an account that moves while it is read, or whose PDS cannot be found again, changes nothing", async () => {
  const { lines, log } = logged();
  const writer = await indexed(ADA);
  const { publicRepos } = pds();
  const signal = new AbortController().signal;
  const old = new URL("https://pds.example");
  let answers: (() => Promise<URL>)[] = [];
  const pdsOf = () => (answers.shift() ?? (() => Promise.resolve(old)))();
  const compare = createIndexComparison({ log, writer, publicRepos: { ...publicRepos, pdsOf }, doubt });
  answers = [() => Promise.resolve(old), () => Promise.resolve(new URL("https://new.example"))];
  await compare(ADA, signal);
  answers = [() => Promise.resolve(old), () => Promise.reject(new Error("the directory is away"))];
  await compare(ADA, signal);
  expect(await left(ADA)).toBe(`${KEPT},${GONE}`);
  expect(lines).toEqual([
    ["index.compare_failed", { reason: "moved" }],
    ["index.compare_failed", { reason: "unavailable" }],
  ]);
  expect(doubted).toEqual([ADA, ADA]);
  await compare(ADA, signal);
  expect(await left(ADA)).toBe(KEPT);
  expect(doubted).toEqual([ADA, ADA]);
});

test.each([
  { page: OLD, asks: false },
  { page: NOW, asks: false },
  { page: NEXT, asks: true },
])(
  "a page here of revision $page, with its repo at an earlier one or not, is asked about: $asks",
  async ({ page, asks }) => {
    const writer = await indexed(ADA);
    const write = { action: "create", cid: CID, value: PAGE } as const;
    const { apply } = await writer.takeTurn(async () => true);
    await apply({ id: 1, type: "record", did: ADA, collection: PAGE_COLLECTION, rkey: "self", rev: page, write });
    await createIndexComparison({ log: logged().log, writer, publicRepos: pds().publicRepos, doubt })(
      ADA,
      new AbortController().signal,
    );
    expect(doubted).toEqual(asks ? [ADA] : []);
  },
);

test("a search for the PDS that does not end is over with the time, before the reading and after it", async () => {
  const writer = await indexed(ADA);
  const { publicRepos } = pds();
  for (const answered of [0, 1]) {
    const over = new AbortController();
    let asked = 0;
    const pdsOf: PublicRepos["pdsOf"] = (_did, options) =>
      asked++ < answered
        ? Promise.resolve(new URL("https://pds.example"))
        : new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("over")));
            over.abort();
          });
    const compare = createIndexComparison({ log: logged().log, writer, publicRepos: { ...publicRepos, pdsOf }, doubt });
    const ended = compare(ADA, over.signal).then(
      () => "whole",
      () => "ended",
    );
    expect(await Promise.race([ended, Bun.sleep(3_000).then(() => "still waiting")])).toBe("ended");
  }
  expect(await left(ADA)).toBe(`${KEPT},${GONE}`);
  expect(doubted).toEqual([ADA, ADA]);
});

test("everyone is compared at start and whenever asked, but for accounts their host does not serve", async () => {
  const { log } = logged();
  const { asked, publicRepos } = pds({ away: [BEA] });
  const writer = await indexed(ADA, BEA, CAT);
  await (
    await writer.takeTurn(async () => true)
  ).apply({ id: 2, type: "identity", did: CAT, handle: null, active: false, status: "deactivated" });
  const jobs = createJobs({ valkey: { url, password, timeoutMs: 1_000 }, log, prefix: `test-${crypto.randomUUID()}` });
  try {
    const comparison = wireIndexComparison({ log, writer, publicRepos, doubt }, jobs);
    const gone = async (did: Did) => {
      const deadline = performance.now() + 10_000;
      while ((await left(did)) !== KEPT && performance.now() < deadline) await Bun.sleep(20);
      return left(did);
    };
    expect(await gone(ADA)).toBe(KEPT);
    expect(await left(BEA)).toBe(`${KEPT},${GONE}`);
    await indexed(ADA);
    comparison.one(ADA);
    expect(await gone(ADA)).toBe(KEPT);
    await indexed(ADA);
    comparison.everyone();
    expect(await gone(ADA)).toBe(KEPT);
    expect(await jobs.exhausted()).toBe(0);
    expect(asked).not.toContain(CAT);
  } finally {
    await jobs.stop();
  }
}, 40_000);

test("a job left for a member who deleted their account asks nobody, and the queue forgets them", async () => {
  const { log } = logged();
  const { asked, publicRepos } = pds();
  const writer = await indexed(BEA);
  await postgres.sql(database, `INSERT INTO app.erased_member (did) VALUES ('${ADA}')`);
  const prefix = `test-${crypto.randomUUID()}`;
  const valkey = clientOf({ url, password, timeoutMs: 5_000 });
  const stored = () => storedUnder(valkey, prefix);
  const until = async (done: () => Promise<boolean>) => {
    const deadline = performance.now() + 15_000;
    while (!(await done())) {
      if (performance.now() > deadline) throw new Error("it did not happen within 15 s");
      await Bun.sleep(50);
    }
  };
  const jobs = createJobs({
    valkey: { url, password, timeoutMs: 1_000 },
    log,
    prefix,
    keepDoneMs: 2_000,
    restoreEveryMs: 500,
  });
  try {
    const comparison = wireIndexComparison({ log, writer, publicRepos, doubt }, jobs);
    // The queue answers: the comparison of everyone at the start is over.
    await until(async () => (await left(BEA)) === KEPT);
    comparison.one(ADA);
    await until(async () => (await stored()).includes(ADA));
    await until(async () => !(await stored()).includes(ADA));
    expect(asked).not.toContain(ADA);
    expect(await left(ADA)).toBe("null");
  } finally {
    await jobs.stop();
    valkey.close();
    await postgres.sql(database, "DELETE FROM app.erased_member");
  }
}, 60_000);
