// The comparison of the index with members' PDSes as it runs: over real Postgres and the real queue, with the PDSes
// standing in. What a comparison changes in the index is in libs/postgres/appview-ingest.integration.test.ts. Fails,
// never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createAppviewIndex } from "../postgres/appview-index.ts";
import { createIndexWriter } from "../postgres/appview-ingest.ts";
import type { IndexedRepos } from "./index-reads.ts";
import { type ComparisonDue, createComparisonDue } from "../postgres/comparison-due.ts";
import { createComparisonPass, type ComparisonPass } from "../postgres/comparison-pass.ts";
import { createLeftRepos, type LeftRepos } from "../postgres/left-repos.ts";
import type { Pool } from "../postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { clientOf } from "../valkey/client.ts";
import { createJobs } from "../valkey/jobs.ts";
import { storedUnder } from "../valkey/test-stored.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createIndexComparison, startIndexComparison } from "./index-comparison.ts";

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password) throw new Error("this test needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const [ADA, BEA, CAT] = ["a", "b", "c"].map((each) => parseDid(`did:plc:${each.repeat(24)}`) as Did) as [Did, Did, Did];
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const [OLD, NOW, NEXT] = ["3n3nteahpxc2d", "3n3pfgfshrz2d", "3n3pfgfshrz2e"] as const;
const [KEPT, GONE] = ["3n3nteahpxc2a", "3n3nteahpxc2b"] as const;
const EDITED = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const PAGE = { $type: PAGE_COLLECTION, visibility: "public" };
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };

let postgres: TestPostgres;
let database: string;
let pool: Pool;
let repos: LeftRepos;
let due: ComparisonDue;
let passes: ComparisonPass;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "indexer", 2);
  repos = createLeftRepos(pool);
  due = createComparisonDue(pool);
  passes = createComparisonPass(pool, 0);
}, 60_000);
afterAll(() => postgres?.stop());
afterEach(() =>
  postgres.sql(
    database,
    "DELETE FROM appview.record; DELETE FROM appview.account; DELETE FROM appview.comparison_due; DELETE FROM appview.comparison; DELETE FROM appview.comparison_pass; DELETE FROM appview.deletion; DELETE FROM appview.left_repo",
  ),
);

/** Whose page the page job is asked to look at. */
let doubted: Did[] = [];
beforeEach(() => void (doubted = []));
const doubt = async (did: Did) => void doubted.push(did);
const isOurs = async () => false;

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
    const collection = searchParams.get("collection");
    if (collection !== PAGE_COLLECTION && collection !== CARD.$type) return Response.json({ records: [] });
    const has = collection === PAGE_COLLECTION ? { rkey: "self", value: PAGE } : { rkey: KEPT, value: CARD };
    return Response.json({
      records: [{ uri: `at://${did}/${has.value.$type}/${has.rkey}`, cid: CID, value: has.value }],
    });
  };
  return { asked, publicRepos: { fetch, pdsOf: async () => new URL("https://pds.example"), covers: () => true } };
}
function logged() {
  const lines: [string, unknown][] = [];
  const line = (event: string, fields?: unknown) => void lines.push([event, fields]);
  return { lines, log: { info: line, warn: line, error: line, logError: () => {} } as Logger };
}

test("a repo written to while it is read is read again, and its deleted card goes", async () => {
  const { lines, log } = logged();
  const { publicRepos } = pds({ revs: [NOW, NEXT] });
  await createIndexComparison({
    due,
    passes,
    left: repos,
    doubt,
    isOurs,
    log,
    writer: await indexed(ADA),
    publicRepos,
  })(ADA, new AbortController().signal);
  expect(await left(ADA)).toBe(KEPT);
  expect(lines).toEqual([["index.corrected", { count: 1 }]]);
  expect(doubted).toEqual([]);
});

/** Tap tells of ADA's account. */
const accountHeard = async (active: boolean) => {
  const { apply } = await createIndexWriter(pool).takeTurn(async () => true);
  const status = active ? "active" : "deactivated";
  await apply({ id: 2, type: "identity", did: ADA, handle: "ada.test", active, status } as never);
};

test.each([
  { when: "found after ours", found: ["ours", "elsewhere"] },
  { when: "found after a look-up that failed", found: ["nowhere", "elsewhere"] },
])("nothing is confirmed or deleted by a server Tap does not listen to, $when", async ({ found }) => {
  const writer = await indexed(ADA);
  await accountHeard(false);
  await accountHeard(true);
  const answers = [...found];
  const pdsOf = async () => {
    const at = (answers.length > 1 ? answers.shift() : answers[0]) ?? "";
    if (at === "nowhere") throw new Error("the directory does not answer");
    return new URL(`https://${at}.example`);
  };
  const covers = ({ hostname }: URL) => hostname === "ours.example";
  const publicRepos = { ...pds().publicRepos, pdsOf, covers };
  const deps = { due, passes, left: repos, doubt, isOurs, log: logged().log, writer, publicRepos };
  await createIndexComparison(deps)(ADA, new AbortController().signal);
  expect(
    await postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record WHERE unconfirmed"),
  ).toBe(`${KEPT},${GONE}`);
});

test("a record Tap sends once more after the account was deactivated stays unconfirmed", async () => {
  await indexed(ADA);
  await accountHeard(false);
  await indexed(ADA);
  expect(
    await postgres.sql(database, "SELECT string_agg(rkey, ',' ORDER BY rkey) FROM appview.record WHERE unconfirmed"),
  ).toBe(`${KEPT},${GONE}`);
});

test("an account that is inactive is asked about once it is active again, and not before", async () => {
  const inTime = () => ({ signal: new AbortController().signal, until: performance.now() + 5_000 });
  await indexed(ADA);
  await accountHeard(false);
  await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
  expect(await due.claim(10, inTime())).toEqual([]);
  await postgres.sql(database, "UPDATE appview.account SET active = true, status = 'active'");
  await accountHeard(true);
  await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
  expect(await due.claim(10, inTime())).toEqual([ADA]);
});

test("an account on a server Tap does not listen to is not compared; its records count again once confirmed back home", async () => {
  const unseen = () =>
    postgres.sql(database, `SELECT string_agg(unconfirmed::text, ',') FROM appview.record WHERE did = '${ADA}'`);
  const writer = await indexed(ADA);
  const { asked, publicRepos } = pds();
  const deps = { due, passes, left: repos, doubt, isOurs, log: logged().log, writer, publicRepos };
  const { signal } = new AbortController();
  await createIndexComparison({ ...deps, publicRepos: { ...publicRepos, covers: () => false } })(ADA, signal);
  expect([await unseen(), asked]).toEqual(["true,true", []]);
  await createIndexComparison(deps)(ADA, signal);
  expect([await left(ADA), await unseen()]).toEqual([KEPT, "false"]);
});

test.each([
  { ours: true, reads: "1" },
  { ours: false, reads: "0" },
])(
  "a type of which the index has nothing is asked for only where the account is of a member of ours: $ours",
  async ({ ours, reads }) => {
    const writer = createIndexWriter(pool);
    await (
      await writer.takeTurn(async () => true)
    ).apply({
      id: 1,
      type: "record",
      did: ADA,
      collection: PAGE_COLLECTION,
      rkey: "self",
      rev: OLD,
      write: { action: "create", cid: CID, value: PAGE },
    });
    const deps = { due, passes, left: repos, doubt, log: logged().log, writer, publicRepos: pds().publicRepos };
    await createIndexComparison({ ...deps, isOurs: async () => ours })(ADA, new AbortController().signal);
    expect(await postgres.sql(database, "SELECT count(*) FROM appview.left_repo")).toBe(reads);
  },
);

test("an account whose last row goes as the process dies is still read again for what it misses", async () => {
  await postgres.sql(database, "DELETE FROM appview.left_repo");
  const writer = await indexed(ADA);
  await postgres.sql(database, `DELETE FROM appview.record WHERE rkey = '${KEPT}'`);
  const dies = {
    ...writer,
    compare: async (...args: Parameters<typeof writer.compare>) => {
      await writer.compare(...args);
      throw new Error("the process died");
    },
  };
  const { publicRepos } = pds();
  const compare = createIndexComparison({
    due,
    passes,
    left: repos,
    doubt,
    isOurs,
    log: logged().log,
    writer: dies,
    publicRepos,
  });
  await expect(compare(ADA, new AbortController().signal)).rejects.toThrow("the process died");
  expect(await left(ADA)).toBe("null");
  expect((await repos.returning(10)).map(({ did }) => did)).toEqual([ADA]);
  await postgres.sql(database, "DELETE FROM appview.left_repo");
});

/** The DID that comes `at`-th of a thousand; the ones between them are for `added`. */
const nth = (at: number, added = "") =>
  `did:plc:${String(at)
    .padStart(3, "0")
    .replace(/[0189]/g, (d) => "abyz"["0189".indexOf(d)] ?? "")}${added}`.padEnd(32, "a");

test.each([
  { limit: 120, within: 3, every: 1 },
  { limit: 40, within: 5, every: 1 },
  { limit: 1, within: 170, every: 10 },
])(
  "runs over everyone that end after $limit of 150 accounts give each its turn, whoever comes and goes",
  async (each) => {
    // The queue stands in, as what it takes and when a run's time is up is what this is about.
    let asked: string[] = [];
    let over = new AbortController();
    let run: ((id: string, signal: AbortSignal) => Promise<void>) | undefined;
    const jobs = {
      start: (job: { run: typeof run }) => {
        run = job.run;
        return {
          enqueue: async (did: string) => {
            await Promise.resolve();
            asked.push(did);
            if (asked.length === each.limit) over.abort();
          },
        };
      },
    };
    const writer = createIndexWriter(pool);
    startIndexComparison(
      {
        due,
        passes,
        left: repos,
        doubt,
        isOurs,
        log: logged().log,
        writer,
        publicRepos: pds().publicRepos,
        ownHosts: [],
      },
      jobs as never,
    );
    const pass = async () => {
      [asked, over] = [[], new AbortController()];
      const ended = await run?.("everyone", over.signal).then(
        () => "whole",
        () => "cut off",
      );
      return { ended, asked: new Set(asked) };
    };
    const add = (dids: string[]) =>
      postgres.sql(
        database,
        `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
       SELECT did, '${CARD.$type}', '${KEPT}', '${CID}', '${OLD}', '{}' FROM unnest('{${dids.join(",")}}'::text[]) AS did`,
      );
    await postgres.sql(database, "DELETE FROM appview.comparison");
    const there = new Set(Array.from({ length: 150 }, (_, at) => nth(at)));
    await add([...there]);
    /** Runs in a row without a turn, for each account that is there. */
    const waited = new Map([...there].map((did) => [did, 0]));
    let longest = 0;
    for (let at = 0; at < 2 * each.within; at++) {
      const done = await pass();
      expect(done.ended).toBe("cut off");
      for (const [did, runs] of waited) {
        waited.set(did, done.asked.has(did) ? 0 : runs + 1);
        longest = Math.max(longest, waited.get(did) ?? 0);
      }
      if (at % each.every !== 0) continue;
      // One goes, now and then the very one a run stopped at, and one comes at another place.
      const gone = at % 2 === 0 ? [...done.asked].at(-1) : [...there][(at * 37) % there.size];
      const comes = nth(
        (at * 53) % 150,
        at
          .toString(36)
          .replace(/[0189]/g, "q")
          .padStart(2, "b"),
      );
      await postgres.sql(database, `DELETE FROM appview.record WHERE did = '${gone}'`);
      there.delete(gone ?? "");
      waited.delete(gone ?? "");
      if (there.has(comes)) continue;
      await add([comes]);
      there.add(comes);
      waited.set(comes, 0);
    }
    expect(longest).toBeLessThan(each.within);
  },
  60_000,
);

test("a run over everyone with the time for it asks for each once, and the next begins anew", async () => {
  const dids = Array.from({ length: 150 }, (_, at) => nth(at)).toSorted();
  await postgres.sql(
    database,
    `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
     SELECT did, '${CARD.$type}', '${KEPT}', '${CID}', '${OLD}', '{}' FROM unnest('{${dids.join(",")}}'::text[]) AS did`,
  );
  const asked: string[] = [];
  let run: ((id: string, signal: AbortSignal) => Promise<void>) | undefined;
  const jobs = {
    start: (job: { run: typeof run }) => {
      run = job.run;
      return { enqueue: (did: string) => Promise.resolve(void asked.push(did)) };
    },
  };
  const writer = createIndexWriter(pool);
  startIndexComparison(
    {
      due,
      passes,
      left: repos,
      doubt,
      isOurs,
      log: logged().log,
      writer,
      publicRepos: pds().publicRepos,
      ownHosts: [],
    },
    jobs as never,
  );
  const signal = new AbortController().signal;
  await writer.reach(dids[119], { signal, until: performance.now() + 5_000 });
  await run?.("everyone", signal);
  expect(asked).toEqual([...dids.slice(120), ...dids.slice(0, 120), expect.stringMatching(/^end [0-9]+$/) as string]);
  expect(await postgres.sql(database, "SELECT count(*) FROM appview.comparison")).toBe("0");
});

test("a run asked for that is cut off is gone on with, and the pass then ends", async () => {
  const dids = Array.from({ length: 150 }, (_, at) => nth(at)).toSorted();
  await postgres.sql(
    database,
    `INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
     SELECT did, '${CARD.$type}', '${KEPT}', '${CID}', '${OLD}', '{}' FROM unnest('{${dids.join(",")}}'::text[]) AS did`,
  );
  const asked: string[] = [];
  const over = new AbortController();
  let run: ((id: string, signal: AbortSignal) => Promise<void>) | undefined;
  const jobs = {
    start: (job: { run: typeof run }) => {
      run = job.run;
      return {
        enqueue: async (id: string) => {
          await Promise.resolve();
          asked.push(id);
          if (asked.length === 41) over.abort();
        },
      };
    },
  };
  const { lines, log } = logged();
  const writer = createIndexWriter(pool);
  const { everyone } = startIndexComparison(
    { due, passes, left: repos, doubt, isOurs, log, writer, publicRepos: pds().publicRepos, ownHosts: [] },
    jobs as never,
  );
  await everyone();
  const [name = ""] = asked;
  await expect(run?.(name, over.signal)).rejects.toThrow();
  const signal = new AbortController().signal;
  // As the queue tries it again: it goes on, and round to those it began with.
  await run?.(name, signal);
  expect(asked.slice(1, 151)).toEqual(dids);
  await run?.(asked.at(-1) ?? "", signal);
  expect(lines).toEqual([["index.pass_done", { ms: expect.any(Number) as number, count: 0 }]]);
});

test("a PDS that does not answer changes nothing, and nor does one nobody can find", async () => {
  const { lines, log } = logged();
  const writer = await indexed(ADA);
  const { publicRepos } = pds({ away: [ADA] });
  const signal = new AbortController().signal;
  await createIndexComparison({ due, passes, left: repos, doubt, isOurs, log, writer, publicRepos })(ADA, signal);
  const pdsOf = () => Promise.reject(new Error("no such account"));
  await createIndexComparison({
    due,
    passes,
    left: repos,
    doubt,
    isOurs,
    log,
    writer,
    publicRepos: { ...publicRepos, pdsOf },
  })(ADA, signal);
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
  const compare = createIndexComparison({
    due,
    passes,
    isOurs,
    left: repos,
    doubt,
    log,
    writer,
    publicRepos: { ...publicRepos, pdsOf },
  });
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
    await createIndexComparison({
      due,
      passes,
      isOurs,
      left: repos,
      log: logged().log,
      writer,
      publicRepos: pds().publicRepos,
      doubt,
    })(ADA, new AbortController().signal);
    expect(doubted).toEqual(asks ? [ADA] : []);
  },
);

test("a search for the PDS that does not end is over with the time, before the reading and after it", async () => {
  const writer = await indexed(ADA);
  const { publicRepos } = pds();
  for (const answered of [0, 1]) {
    const over = new AbortController();
    let asked = 0;
    const pdsOf: IndexedRepos["pdsOf"] = (_did, options) =>
      asked++ < answered
        ? Promise.resolve(new URL("https://pds.example"))
        : new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("over")));
            over.abort();
          });
    const compare = createIndexComparison({
      due,
      passes,
      isOurs,
      left: repos,
      doubt,
      log: logged().log,
      writer,
      publicRepos: { ...publicRepos, pdsOf },
    });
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
    const comparison = startIndexComparison(
      { due, passes, left: repos, doubt, isOurs, log, writer, publicRepos, ownHosts: [] },
      jobs,
    );
    const gone = async (did: Did) => {
      // Longer than the ten seconds between two looks for who is due.
      const deadline = performance.now() + 20_000;
      while ((await left(did)) !== KEPT && performance.now() < deadline) await Bun.sleep(20);
      return left(did);
    };
    expect(await gone(ADA)).toBe(KEPT);
    expect(await left(BEA)).toBe(`${KEPT},${GONE}`);
    await indexed(ADA);
    await writer.askNow(ADA);
    expect(await gone(ADA)).toBe(KEPT);
    await indexed(ADA);
    await comparison.everyone();
    expect(await gone(ADA)).toBe(KEPT);
    expect(await jobs.exhausted()).toBe(0);
    expect(asked).not.toContain(CAT);
  } finally {
    await jobs.stop();
  }
}, 70_000);

describe("passes over everyone that are asked for", () => {
  /** A PDS that says when each comparison is under way, and answers its list only once `gate` is open. */
  function held() {
    const { publicRepos } = pds();
    const gate = Promise.withResolvers<void>();
    const compared: string[] = [];
    let [now, most] = [0, 0];
    // Each comparison lists the one type the index has of these accounts once.
    const fetch: typeof publicRepos.fetch = async (input) => {
      const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
      if (!pathname.endsWith("listRecords")) return publicRepos.fetch(input);
      compared.push(searchParams.get("repo") ?? "");
      most = Math.max(most, (now += 1));
      await gate.promise;
      now -= 1;
      return publicRepos.fetch(input);
    };
    return { gate, compared, most: () => most, publicRepos: { ...publicRepos, fetch } };
  }
  /** Runs `work` beside a comparison that looks each second, whose passes are `apartMs` apart. */
  async function beside(
    apartMs: number,
    work: (
      at: ReturnType<typeof held> & ReturnType<typeof logged> & { everyone: () => Promise<void> },
    ) => Promise<void>,
  ) {
    const [answers, notes] = [held(), logged()];
    const writer = await indexed(ADA, BEA, CAT);
    const jobs = createJobs({
      valkey: { url: url as string, password: password as string, timeoutMs: 1_000 },
      log: notes.log,
      prefix: `test-${crypto.randomUUID()}`,
    });
    try {
      const { everyone } = startIndexComparison(
        {
          ...{ due, passes, left: repos, doubt, isOurs, writer, log: notes.log, publicRepos: answers.publicRepos },
          ...{ passes: createComparisonPass(pool, apartMs), ownHosts: ["pds.example"] },
          looks: { cron: "* * * * * *", apartMs: 500 },
        },
        jobs,
      );
      await work({ ...answers, ...notes, everyone });
    } finally {
      answers.gate.resolve();
      await jobs.stop();
    }
  }
  const until = async (done: () => boolean) => {
    const deadline = performance.now() + 20_000;
    while (!done()) {
      if (performance.now() > deadline) throw new Error("it did not happen within 20 s");
      await Bun.sleep(20);
    }
  };
  const done = (lines: [string, unknown][]) => lines.filter(([event]) => event === "index.pass_done");
  const ALL = [ADA, BEA, CAT];

  test(
    "however often during a pass, give one more after it, two accounts at a time",
    () =>
      beside(0, async ({ gate, compared, most, lines, everyone }) => {
        await until(() => compared.length === 2);
        for (let times = 0; times < 5; times += 1) await everyone();
        await Bun.sleep(1_500);
        expect(compared).toHaveLength(2);
        gate.resolve();
        await until(() => done(lines).length === 2);
        await Bun.sleep(3_000);
        expect(compared.toSorted()).toEqual([...ALL, ...ALL].toSorted());
        expect(most()).toBe(2);
      }),
    60_000,
  );

  test(
    "soon after one ended, wait, and are not forgotten; the log says what each pass came to",
    () =>
      beside(5_000, async ({ gate, compared, lines, everyone }) => {
        gate.resolve();
        await until(() => done(lines).length === 1);
        const ended = performance.now();
        expect(done(lines)).toEqual([["index.pass_done", { ms: expect.any(Number) as number, count: 3 }]]);
        for (let times = 0; times < 5; times += 1) await everyone();
        await Bun.sleep(3_000);
        expect(compared).toHaveLength(3);
        await until(() => done(lines).length === 2);
        expect(performance.now() - ended).toBeGreaterThan(4_900);
        await Bun.sleep(7_000);
        expect(compared.toSorted()).toEqual([...ALL, ...ALL].toSorted());
        expect(done(lines)[1]).toEqual(["index.pass_done", { ms: expect.any(Number) as number, count: 0 }]);
      }),
    60_000,
  );

  test(
    "wait for as long as the last one took",
    () =>
      beside(0, async ({ gate, compared, lines, everyone }) => {
        await until(() => compared.length === 2);
        await Bun.sleep(4_000);
        gate.resolve();
        await until(() => done(lines).length === 1);
        const ended = performance.now();
        await everyone();
        await Bun.sleep(2_500);
        expect(compared).toHaveLength(3);
        await until(() => compared.length > 3);
        expect(performance.now() - ended).toBeGreaterThan(3_900);
      }),
    60_000,
  );
});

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
    startIndexComparison({ due, passes, left: repos, doubt, isOurs, log, writer, publicRepos, ownHosts: [] }, jobs);
    // The queue answers: the comparison of everyone at the start is over.
    await until(async () => (await left(BEA)) === KEPT);
    await postgres.sql(database, `INSERT INTO appview.comparison_due (did, due_at) VALUES ('${ADA}', now())`);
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

describe("an account with cards Tap sent after a newer delete", () => {
  const signal = new AbortController().signal;
  const inTime = () => ({ signal, until: performance.now() + 5_000 });
  const LATER = "3n3pfgfshrz2f";
  const rows = () =>
    postgres.sql(
      database,
      "SELECT coalesce(string_agg(rkey || CASE WHEN unconfirmed THEN ' unseen' ELSE '' END, ',' ORDER BY rkey, unconfirmed), '') FROM appview.record",
    );
  const isDue = async () => (await postgres.sql(database, "SELECT count(*) FROM appview.comparison_due")) === "1";
  const send = async (rkey: string, rev: string, value: { readonly $type: string } | null = CARD) => {
    const { apply } = await createIndexWriter(pool, { quietMs: 0 }).takeTurn(async () => true);
    const write = value === null ? ({ action: "delete" } as const) : ({ action: "create", cid: CID, value } as const);
    await apply({ id: 1, type: "record", did: ADA, collection: value?.$type ?? CARD.$type, rkey, rev, write });
  };
  /** Something else of theirs was deleted at `rev`. */
  const deleted = (rev: string = NOW) => send("another", rev, null);
  const comparing = (publicRepos: IndexedRepos) =>
    createIndexComparison({
      due,
      passes,
      left: repos,
      doubt,
      isOurs,
      log: logged().log,
      writer: createIndexWriter(pool),
      publicRepos,
    })(ADA, signal);
  /** Does `work` once, as the PDS is asked for the first time. */
  const meanwhile = (publicRepos: IndexedRepos, work: () => Promise<void>): IndexedRepos => {
    let first = true;
    return {
      ...publicRepos,
      fetch: async (input, init) => {
        const answer = await publicRepos.fetch(input, init);
        if (!first) return answer;
        first = false;
        await work();
        return answer;
      },
    };
  };
  /** Fails whatever would show the card at `rkey`, were it for a moment. */
  const neverShown = (rkey: string) =>
    postgres.sql(
      database,
      `ALTER TABLE appview.record ADD CONSTRAINT never_shown CHECK (unconfirmed OR rkey <> '${rkey}') NOT VALID`,
    );
  afterEach(() => postgres.sql(database, "ALTER TABLE appview.record DROP CONSTRAINT IF EXISTS never_shown"));

  test("keeps the one its PDS has, for all to see, loses the other, and is due no more", async () => {
    await deleted();
    // Of the very revision the PDS is at, too: that alone confirms nothing.
    await send(KEPT, NOW);
    await send(GONE, OLD);
    expect([await rows(), await isDue()]).toEqual([`${KEPT} unseen,${GONE} unseen`, true]);
    await comparing(pds().publicRepos);
    expect([await rows(), await isDue()]).toEqual([KEPT, false]);
  });

  test("stays due while its PDS is away, less often each time, with the cards unseen", async () => {
    await deleted();
    await send(GONE, OLD);
    expect(await due.claim(10, inTime())).toEqual([ADA]);
    await comparing(pds({ away: [ADA] }).publicRepos);
    expect([await rows(), await isDue()]).toEqual([`${GONE} unseen`, true]);
    expect(await due.claim(10, inTime())).toEqual([]);
    const wait = () =>
      postgres.sql(database, "SELECT round(extract(epoch FROM due_at - now()) / 60) FROM appview.comparison_due");
    expect(await wait()).toBe("1");
    // One more that comes in does not have a PDS that is away asked sooner.
    await send(KEPT, OLD);
    expect(await wait()).toBe("1");
    await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
    await due.claim(10, inTime());
    expect(await wait()).toBe("2");
  });

  test("is asked about by the time the first of them set, however many come after it", async () => {
    await deleted();
    const at = () => postgres.sql(database, "SELECT extract(epoch FROM due_at) FROM appview.comparison_due");
    await send(KEPT, OLD);
    const first = await at();
    for (let more = 0; more < 5; more++) await send(`more-${more}`, OLD);
    expect(await at()).toBe(first);
  });

  test.each([{ before: "nothing was due" }, { before: "it was due already" }])(
    "shows nothing on an answer from before a card was deleted and came back, when $before",
    async ({ before }) => {
      await send(KEPT, OLD);
      if (before === "it was due already") {
        await deleted("3n3nteahpxc2z");
        await send("waits", OLD);
      }
      const { publicRepos } = pds();
      await comparing(
        meanwhile(publicRepos, async () => {
          await send(KEPT, NEXT, null);
          await neverShown(KEPT);
          await send(KEPT, OLD);
        }),
      );
      expect(await rows()).toContain(`${KEPT} unseen`);
      expect(await isDue()).toBe(true);
      const soon = "SELECT due_at < now() + interval '10 seconds' FROM appview.comparison_due";
      expect(await postgres.sql(database, soon)).toBe("t");
    },
  );

  test("whose page has another content now, for fewer people, is never found by the old one", async () => {
    const people = await postgres.connectAs(database, "backend", 1);
    const search = createAppviewIndex(people);
    const found = async () => (await search.people(null, 10, [])).length;
    await send("self", OLD, { $type: "sh.unset.actor.profile" });
    await deleted();
    await send("self", OLD, PAGE);
    expect(await found()).toBe(0);
    const { publicRepos } = pds();
    const mine = { ...PAGE, visibility: "owner-only" };
    await comparing({
      ...publicRepos,
      fetch: async (input) => {
        const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
        if (pathname.endsWith("getLatestCommit")) return Response.json({ cid: CID, rev: LATER });
        const collection = searchParams.get("collection");
        const [cid, value] = collection === PAGE_COLLECTION ? [EDITED, mine] : [CID, { $type: collection }];
        return Response.json({ records: [{ uri: `at://${ADA}/${collection}/self`, cid, value }] });
      },
    });
    expect(await found()).toBe(0);
    // Its level is known now, so it is the page the index has.
    const page = `SELECT value->>'visibility', unconfirmed FROM appview.record WHERE collection = '${PAGE_COLLECTION}'`;
    expect(await postgres.sql(database, page)).toBe("owner-only|f");
    await people.close();
  });

  test("whose page is for fewer people keeps it when its PDS is at a state from before the last delete and has none", async () => {
    const people = await postgres.connectAs(database, "backend", 1);
    await send("self", OLD, { $type: "sh.unset.actor.profile" });
    await deleted(NEXT);
    const closed = { ...PAGE, visibility: "owner-only" };
    await send("self", OLD, closed);
    const repo = (rev: string): IndexedRepos => ({
      ...pds().publicRepos,
      fetch: async (input) => {
        const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
        if (pathname.endsWith("getLatestCommit")) return Response.json({ cid: CID, rev });
        const collection = searchParams.get("collection");
        if (collection === PAGE_COLLECTION) return Response.json({ records: [] });
        return Response.json({
          records: [{ uri: `at://${ADA}/${collection}/self`, cid: CID, value: { $type: collection } }],
        });
      },
    });
    await comparing(repo(NOW));
    expect([await rows(), await isDue()]).toEqual(["self,self unseen", true]);
    expect(await createAppviewIndex(people).people(null, 10, [])).toEqual([]);
    await comparing(repo(NEXT));
    expect(await rows()).toBe("self");
    await people.close();
  });

  test("does not keep one that only is to be compared from its turn", async () => {
    await postgres.sql(
      database,
      `WITH a AS (SELECT 'did:plc:' || repeat(chr(97 + i), 24) AS did, i FROM generate_series(1, 20) AS i),
         r AS (INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed)
           SELECT did, '${CARD.$type}', '${KEPT}', '${CID}', '${OLD}', '{}', true FROM a)
       INSERT INTO appview.comparison_due (did, due_at) SELECT did, now() - i * interval '1 second' FROM a
       UNION ALL SELECT '${ADA}', now() - interval '1 minute'`,
    );
    const look = await due.claim(20, inTime());
    expect(look).toHaveLength(20);
    expect(look).toContain(ADA);
    // Most of a look is still theirs that nobody is shown yet.
    await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
    await postgres.sql(
      database,
      `INSERT INTO appview.comparison_due (did, due_at) SELECT 'did:plc:' || repeat(chr(97 + i), 23) || '2', now() - interval '1 hour' FROM generate_series(1, 20) AS i`,
    );
    const unseen = (await due.claim(20, inTime())).filter((did) => !did.endsWith("2") && did !== ADA);
    expect(unseen).toHaveLength(15);
  });

  test.each([
    { answers: true, tries: "0", soon: "t" },
    { answers: false, tries: "3", soon: "f" },
  ])(
    "too many to list are asked for again soon while some are settled, and less often when none is: $answers",
    async ({ answers, tries, soon }) => {
      await deleted();
      for (let at = 0; at < 30; at++) await send(`card-${at}`, OLD);
      await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now(), attempts = 2");
      expect(await due.claim(10, inTime())).toEqual([ADA]);
      const { publicRepos } = pds();
      await comparing({
        ...publicRepos,
        fetch: async (input) => {
          const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
          if (pathname.endsWith("getLatestCommit")) return publicRepos.fetch(input);
          if (pathname.endsWith("listRecords")) return Response.json({ records: [], cursor: "" });
          if (!answers) return new Response(null, { status: 502 });
          const uri = `at://${ADA}/${searchParams.get("collection")}/${searchParams.get("rkey")}`;
          return Response.json({ uri, cid: CID, value: CARD });
        },
      });
      const shown = "SELECT count(*) FROM appview.record WHERE NOT unconfirmed";
      expect(await postgres.sql(database, shown)).toBe(answers ? "25" : "0");
      const next = "SELECT attempts, due_at < now() + interval '10 seconds' FROM appview.comparison_due";
      expect(await postgres.sql(database, next)).toBe(`${tries}|${soon}`);
    },
  );

  test("is one of no more than a look takes, also when Postgres still takes the table for almost empty", async () => {
    // Its statistics from when one account was due have it go over the accounts first, and choose anew for each.
    await deleted();
    await send(KEPT, OLD);
    await postgres.sql(database, "ANALYZE appview.comparison_due; ANALYZE appview.record");
    await postgres.sql(
      database,
      `INSERT INTO appview.comparison_due (did, due_at) SELECT 'did:plc:' || repeat(chr(97 + i), 24), now() FROM generate_series(1, 20) AS i`,
    );
    await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
    const looks = [await due.claim(8, inTime()), await due.claim(8, inTime()), await due.claim(8, inTime())];
    expect(looks.map((dids) => dids.length)).toEqual([8, 8, 5]);
    expect(looks[0]).toContain(ADA);
    expect(new Set(looks.flat()).size).toBe(21);
  });

  test("stays due with nothing left that waits while there is more to ask, or more came in meanwhile", async () => {
    await postgres.sql(
      database,
      `INSERT INTO appview.comparison_due (did, due_at, attempts) VALUES ('${ADA}', now() + interval '1 hour', 2)`,
    );
    const state = () =>
      postgres.sql(database, "SELECT attempts, due_at < now() + interval '10 seconds' FROM appview.comparison_due");
    const version = await due.version(ADA, inTime());
    await due.settle(ADA, version, inTime(), true);
    expect(await state()).toBe("0|t");
    await due.settle(ADA, crypto.randomUUID(), inTime());
    expect(await isDue()).toBe(true);
    await due.settle(ADA, version, inTime());
    expect(await isDue()).toBe(false);
  });

  test("stays due when another comes while its PDS is read", async () => {
    await deleted();
    await send(GONE, OLD);
    const { publicRepos } = pds();
    await comparing(meanwhile(publicRepos, () => send(KEPT, OLD)));
    expect(await isDue()).toBe(true);
    await comparing(publicRepos);
    expect([await rows(), await isDue()]).toEqual([KEPT, false]);
  });

  test("a card a comparison removed stays unseen when Tap sends it once more", async () => {
    await send(GONE, OLD);
    await comparing(pds().publicRepos);
    expect(await rows()).toBe("");
    await neverShown(GONE);
    await send(GONE, OLD);
    expect(await rows()).toBe(`${GONE} unseen`);
  });
});
