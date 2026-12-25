// What becomes of records Tap sent after a newer delete, at an API that cannot write the index: it has the login of `backend` alone.
// Over real Postgres and the real queue, with the members' PDS a server on this machine. That such a record is marked
// is in index-reader.integration.test.ts. Fails, never skips, without them (PGHOST, PGUSER, VALKEY_URL, VALKEY_PASSWORD).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createPublicProfiles } from "../atproto/public-profile.ts";
import type { Narrowing } from "../../shared/documents/narrowing.ts";
import { boundAtprotoFetch } from "../atproto/bounded-fetch.ts";
import { createNetGuard, libraryFetch } from "../egress/index.ts";
import { createAppviewIndex } from "../postgres/appview-index.ts";
import { createIndexWriter } from "../postgres/appview-ingest.ts";
import type { Pool } from "../postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createJobs, type Jobs } from "../valkey/jobs.ts";
import { PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createPublicIndex } from "./public-index.ts";

const { VALKEY_URL: url, VALKEY_PASSWORD: password } = process.env;
if (!url || !password) throw new Error("this test needs a Valkey: set VALKEY_URL and VALKEY_PASSWORD");

const ADA = `did:plc:${"a".repeat(24)}`;
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const OTHER = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.card.code", text: "hi" } };
const PAGE = { $type: PAGE_COLLECTION, visibility: "public" };
const [OLD, NOW, NEXT, AFTER, LAST] = [
  "3n3nteahpxc2d",
  "3n3pfgfshrz2d",
  "3n3pfgfshrz2e",
  "3n3pfgfshrz2g",
  "3n3pfgfshrz2i",
] as const;
const BETWEEN = "3n3pfgfshrz2f";
const [KEPT, GONE, CHANGED, LATER] = ["3n3nteahpxc2a", "3n3nteahpxc2b", "3n3nteahpxc2c", "3n3nteahpxc2e"] as const;
const note = (event: string, fields?: unknown) => void logged.push([event, fields]);
const log: Logger = { info: note, warn: note, error: note, logError: () => {} };

let postgres: TestPostgres;
let database: string;
let indexer: Pool;
let backend: Pool;
let pds: ReturnType<typeof Bun.serve>;
let jobs: Jobs;
/** What every member has at the PDS, by key; whether it answers; and what happens before it does. */
let has: Readonly<Record<string, string>>;
let away: boolean;
/** The revision its repo is at. */
let revision: string;
/** What it answers for a single record in place of the record, when it does not say whether it is there. */
let unclear: (() => Response) | undefined;
/** The CID of their page there, whether its lists never end, and what its host is called. */
let page: string | undefined;
let endless: boolean;
/** Their page there, in place of PAGE. */
let listed: object | undefined;
let host: (did: string) => string;
/** The profile the PDS has while a visitor looks at the page. */
let profile: object | undefined;
const PROFILE = "sh.unset.actor.profile";
let meanwhile: (() => Promise<void>) | undefined;
/** What happens before it answers for a single record, and what a PDS at `localhost` has instead, at the revision NOW. */
let beforeRecord: (() => void) | undefined;
let elsewhere: Readonly<Record<string, string>> | undefined;
/** Whose repo was asked for and when, and the most requests there were at once. */
let asked: { did: string; at: number }[];
let most: number;
/** What the API logged. */
let logged: [string, unknown][];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  indexer = await postgres.connectAs(database, "indexer", 2);
  backend = await postgres.connectAs(database, "backend", 4);
  let now = 0;
  pds = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { pathname, searchParams, hostname } = new URL(request.url);
      const other = hostname === "localhost" ? elsewhere : undefined;
      const did = searchParams.get("did") ?? searchParams.get("repo") ?? "";
      asked.push({ did, at: performance.now() });
      most = Math.max(most, ++now);
      const before = meanwhile;
      meanwhile = undefined;
      await before?.();
      await Bun.sleep(5);
      now--;
      if (away) return new Response(null, { status: 502 });
      if (pathname.endsWith("getLatestCommit")) return Response.json({ cid: CID, rev: other ? NOW : revision });
      if (pathname.endsWith("getRecord") && unclear) return unclear();
      if (pathname.endsWith("getRecord")) {
        beforeRecord?.();
        const [collection, rkey = ""] = [searchParams.get("collection"), searchParams.get("rkey") ?? ""];
        if (collection === PROFILE && profile !== undefined)
          return Response.json({ uri: `at://${did}/${collection}/${rkey}`, cid: CID, value: profile });
        const cid = collection === PAGE_COLLECTION ? page : (other ?? has)[rkey];
        if (cid === undefined) return Response.json({ error: "RecordNotFound" }, { status: 400 });
        const value = collection === PAGE_COLLECTION ? (listed ?? PAGE) : CARD;
        return Response.json({ uri: `at://${did}/${collection}/${rkey}`, cid, value });
      }
      if (endless) {
        const cursor = Number(searchParams.get("cursor") ?? 0) + 1;
        const uri = (at: number) => `at://${did}/${CARD.$type}/${cursor}-${at}`;
        const many = Array.from({ length: 100 }, (_, at) => ({ uri: uri(at), cid: CID, value: CARD }));
        return Response.json({ cursor: String(cursor), records: many });
      }
      const records = Object.entries(has).map(([rkey, cid]) => ({
        uri: `at://${did}/${CARD.$type}/${rkey}`,
        cid,
        value: CARD,
      }));
      return Response.json({ records: searchParams.get("collection") === CARD.$type ? records : [] });
    },
  });
}, 60_000);
afterAll(() => Promise.all([postgres?.stop(), pds?.stop(true)]));
beforeEach(async () => {
  await postgres.sql(
    database,
    "DELETE FROM appview.record; DELETE FROM appview.comparison_due; DELETE FROM appview.page_change; DELETE FROM appview.deletion; DELETE FROM appview.account",
  );
  has = { [KEPT]: CID, [CHANGED]: OTHER, [LATER]: CID };
  [away, meanwhile, asked, most, page, endless] = [false, undefined, [], 0, undefined, false];
  host = () => "127.0.0.1";
  [unclear, beforeRecord, elsewhere, listed] = [undefined, undefined, undefined, undefined];
  revision = AFTER;
  profile = undefined;
  logged = [];
});
afterEach(() => jobs?.stop());

/** An API without PG_INDEXER_PASSWORD. It looks at once, and then every ten seconds. */
const startApi = (ownHosts: string[] = [], covers: (pds: URL) => boolean = () => true) => {
  jobs = createJobs({
    valkey: { url, password, timeoutMs: 1_000 },
    log,
    prefix: `test-${crypto.randomUUID()}`,
  });
  const guard = createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) });
  const publicRepos = {
    fetch: boundAtprotoFetch(libraryFetch(guard)),
    pdsOf: async (did: string) => new URL(`http://${host(did)}:${pds.port}`),
  };
  createPublicIndex(
    { config: { INTERNAL_HOSTS: ownHosts }, log, guard, pool: backend, publicRepos, covers } as never,
    jobs,
  );
};
type Sent = { did?: string; rev?: string; again?: boolean; collection?: string; deleted?: boolean };
/** Tap sends the card at `rkey`, by default `again`: after something of theirs was deleted that is newer. */
async function send(rkey: string, sent: Sent = {}): Promise<void> {
  const { did = ADA, rev = OLD, again = true, collection = CARD.$type, deleted = false } = sent;
  const { apply } = await createIndexWriter(indexer, { quietMs: 0 }).takeTurn(async () => true);
  const value = collection === PAGE_COLLECTION ? PAGE : CARD;
  const write = deleted ? ({ action: "delete" } as const) : ({ action: "create", cid: CID, value } as const);
  const at = { id: 1, type: "record", did } as const;
  if (again) await apply({ ...at, collection, rkey: "another", rev: NEXT, write: { action: "delete" } });
  await apply({ ...at, collection, rkey, rev, write });
}
const rows = () =>
  postgres.sql(
    database,
    "SELECT coalesce(string_agg(rkey || CASE WHEN unconfirmed THEN ' unseen' ELSE '' END, ',' ORDER BY rkey, unconfirmed), '') FROM appview.record",
  );
const dueCount = async () => Number(await postgres.sql(database, "SELECT count(*) FROM appview.comparison_due"));
/** Two looks may be nearly twenty seconds apart. */
const until = async (done: () => boolean | Promise<boolean>, ms = 30_000) => {
  const deadline = performance.now() + ms;
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error(`it did not happen within ${ms} ms`);
    await Bun.sleep(20);
  }
};

test("only the card the PDS has as Tap sent it is shown; a deleted one goes; a changed one waits", async () => {
  for (const rkey of [KEPT, GONE, CHANGED]) await send(rkey);
  await send("self", { collection: PAGE_COLLECTION });
  await postgres.sql(
    database,
    `DELETE FROM appview.page_change; WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
      VALUES ('', encode(sha256('a'), 'hex') || '@did.invalid', false) RETURNING id)
      INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${ADA}', 'atproto', id, now() FROM u`,
  );
  startApi();
  await until(async () => (await rows()) === `${KEPT},${CHANGED} unseen`);
  // The page that went is looked at again, and the account stays due for the ones that wait.
  await until(async () => (await postgres.sql(database, "SELECT count(*) FROM appview.page_change")) === "1");
  expect(await dueCount()).toBe(1);
}, 30_000);

/** Tap tells of ADA's account, and what follows of that is done. */
const accountHeard = async (active: boolean) => {
  const { apply } = await createIndexWriter(indexer, { quietMs: 0 }).takeTurn(async () => true);
  const status = active ? "active" : "deactivated";
  await apply({ id: 2, type: "identity", did: ADA, handle: "ada.test", active, status } as never);
  // The page job asks its PDS whether it serves the account, and has it active again.
  if (active) await postgres.sql(database, "UPDATE appview.account SET active = true, status = 'active'");
};

test("what an account had before it was deactivated is asked about once it is back, and shown again if it is there", async () => {
  await send(KEPT, { again: false });
  await send(GONE, { again: false });
  await accountHeard(false);
  expect([await rows(), await dueCount()]).toEqual([`${KEPT} unseen,${GONE} unseen`, 1]);
  await accountHeard(true);
  startApi();
  await until(async () => (await rows()) === KEPT);
  await until(async () => (await dueCount()) === 0);
}, 30_000);

describe.each([
  { waits: "one record", more: 0 },
  { waits: "more than are asked for singly", more: 30 },
])("of $waits nothing is confirmed by a server Tap does not listen to", ({ more }) => {
  // The first look-up is for the turn. The server at `localhost` is not one Tap listens to.
  test.each([
    { when: "found after ours", ours: (at: number) => at <= 2, fails: 0 },
    { when: "found after a look-up that failed", ours: () => false, fails: 2 },
  ])("when it is $when", async ({ ours, fails }) => {
    const rkeys = [KEPT, ...Array.from({ length: more }, (_, at) => `more-${at}`)];
    has = Object.fromEntries(rkeys.map((rkey) => [rkey, CID]));
    elsewhere = has;
    for (const rkey of rkeys) await send(rkey, { again: false });
    await accountHeard(false);
    await accountHeard(true);
    await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
    let found = 0;
    host = () => {
      if (++found === fails) throw new Error("the directory does not answer");
      return ours(found) ? "127.0.0.1" : "localhost";
    };
    startApi([], ({ hostname }) => hostname === "127.0.0.1");
    await until(async () => (await postgres.sql(database, "SELECT max(attempts) FROM appview.comparison_due")) === "1");
    await Bun.sleep(500);
    expect(await postgres.sql(database, "SELECT count(*) FROM appview.record WHERE unconfirmed")).toBe(
      `${rkeys.length}`,
    );
  });
});

test("an answer from before an account was deactivated confirms nothing", async () => {
  await send(KEPT);
  meanwhile = () => accountHeard(false);
  startApi();
  await until(() => asked.length >= 3);
  await Bun.sleep(300);
  expect(await rows()).toBe(`${KEPT} unseen`);
}, 30_000);

test("nothing is confirmed by a server Tap does not listen to", async () => {
  await send(KEPT);
  startApi([], () => false);
  // It was looked at: it is due again later.
  await until(async () => (await postgres.sql(database, "SELECT max(attempts) FROM appview.comparison_due")) === "1");
  await Bun.sleep(300);
  expect([await rows(), await dueCount(), asked]).toEqual([`${KEPT} unseen`, 1, []]);
}, 30_000);

test("a card its PDS has no more stays unseen when a version from before that comes late", async () => {
  await send(GONE);
  startApi();
  await until(async () => (await rows()) === "");
  await jobs.stop();
  // Changed after the delete the index knew of, and deleted before the PDS was asked.
  await send(GONE, { rev: BETWEEN, again: false });
  expect(await rows()).toBe(`${GONE} unseen`);
  // What came after the PDS was asked is new.
  await send(LATER, { rev: LAST, again: false });
  expect(await rows()).toBe(`${GONE} unseen,${LATER}`);
}, 30_000);

test("a PDS that is at an earlier state than the last delete confirms nothing", async () => {
  await send(KEPT);
  await send(GONE);
  // Of a later revision than it is at, so neither there nor gone.
  await send("newer", { rev: NEXT });
  revision = NOW;
  startApi();
  await until(async () => (await rows()) === `${KEPT} unseen,newer unseen`);
  await Bun.sleep(300);
  expect([await rows(), await dueCount()]).toEqual([`${KEPT} unseen,newer unseen`, 1]);
}, 30_000);

/** What a visitor sees of ADA's page: the texts of its cards, or why there are none. */
const visitorSees = async (narrowings: readonly Narrowing[] = []) => {
  await postgres.sql(
    database,
    `INSERT INTO appview.account (did, active, status) VALUES ('${ADA}', true, 'active') ON CONFLICT DO NOTHING`,
  );
  const pdsOf = () => new URL(`http://127.0.0.1:${pds.port}`);
  const profiles = createPublicProfiles({
    fetch: (input, init) => fetch(input, init),
    identity: {
      pdsOf: async () => pdsOf(),
      resolve: async (did: string) => ({ did, pds: pdsOf(), handle: { status: "invalid" } }),
    } as never,
    index: createAppviewIndex(backend),
    covers: () => true,
    narrowings: { of: async () => narrowings },
  });
  const read = await profiles.read(ADA);
  return read.ok ? [read.visibility, read.cards.length] : read.reason;
};
const listing = (rkey: string) => ({
  $type: PAGE_COLLECTION,
  visibility: "public",
  cards: [{ uri: `at://${ADA}/${CARD.$type}/${rkey}` }],
});

test("a card deleted since is not shown from a server that is at an earlier state, whoever still lists it", async () => {
  const { apply } = await createIndexWriter(indexer, { quietMs: 0 }).takeTurn(async () => true);
  const at = { id: 1, type: "record", did: ADA } as const;
  const page = { action: "create", cid: OTHER, value: listing(GONE) } as const;
  await apply({ ...at, collection: PAGE_COLLECTION, rkey: "self", rev: OLD, write: page });
  // Another app deletes the card and leaves it on the page; then Tap sends its older version again.
  await send(GONE);
  expect(await rows()).toBe(`${GONE} unseen,self`);
  // The server says that it is there still.
  [has, revision, profile] = [{ [GONE]: CID }, NOW, {}];
  expect(await visitorSees()).toEqual(["public", 0]);
  revision = AFTER;
  expect(await visitorSees()).toEqual(["public", 1]);
}, 30_000);

test("an account without a profile is told from one whose server is behind the account's last delete", async () => {
  await send(GONE, { rev: NEXT, again: false, deleted: true });
  [page, listed, revision] = [OTHER, listing(GONE), NOW];
  expect(await visitorSees()).toBe("unavailable");
  revision = LAST;
  expect(await visitorSees()).toBe("no_profile");
  profile = {};
  expect(await visitorSees()).toEqual(["public", 0]);
}, 30_000);

test("a card or page the index has nothing of is not shown from a server that is behind the account's last delete", async () => {
  // Another app deletes the card and leaves it on the page. The index keeps the revision, and no row of the card.
  await send(GONE, { rev: NEXT, again: false, deleted: true });
  expect(await rows()).toBe("");
  [has, page, listed, revision, profile] = [{ [GONE]: CID }, OTHER, listing(GONE), NOW, {}];
  expect(await visitorSees()).toBe("unavailable");
  const { apply } = await createIndexWriter(indexer, { quietMs: 0 }).takeTurn(async () => true);
  const write = { action: "create", cid: OTHER, value: listing(GONE) } as const;
  await apply({ id: 1, type: "record", did: ADA, collection: PAGE_COLLECTION, rkey: "self", rev: LAST, write });
  expect(await visitorSees()).toEqual(["public", 0]);
  revision = LAST;
  expect(await visitorSees()).toEqual(["public", 1]);
}, 30_000);

test("a page and a card the index never had stay closed by a finished change until the member opened them since", async () => {
  const finished = (card: string, opened: string | null = null): Narrowing => ({
    card,
    level: "only-me",
    ownLevel: null,
    withPage: false,
    version: card,
    state: "finished",
    sourceCid: opened,
    rev: NEXT,
  });
  [has, page, listed, profile] = [{ [KEPT]: CID }, OTHER, listing(KEPT), {}];
  revision = NOW;
  expect(await visitorSees([finished("")])).toEqual(["only-me", 1]);
  expect(await visitorSees([finished(KEPT)])).toEqual(["public", 0]);
  // A later commit, whoever's, says nothing about that.
  revision = AFTER;
  expect(await visitorSees([finished(""), finished(KEPT)])).toEqual(["only-me", 0]);
  expect(await visitorSees([finished("", OTHER), finished(KEPT, CID)])).toEqual(["public", 1]);
}, 30_000);

test.each([
  { what: "is put back to an earlier state", shows: `${GONE} unseen` },
  { what: "moves to a PDS that is at an earlier state", shows: "" },
])(
  "a card is not shown by the revision of one state and the record of another, when the repo $what",
  async (each) => {
    await send(GONE);
    let found = 0;
    if (each.shows === "") {
      // Found there for the turn, for whether Tap listens to it, and before and after its revision was read; from then on elsewhere.
      host = () => (++found > 4 ? "localhost" : "127.0.0.1");
      elsewhere = { [GONE]: CID };
    } else beforeRecord = () => void ([has, revision] = [{ [GONE]: CID }, NOW]);
    startApi();
    await until(() => asked.length >= 3);
    await Bun.sleep(300);
    expect(await rows()).toBe(each.shows);
  },
  40_000,
);

test.each([{ endlessly: false }, { endlessly: true }])(
  "hundreds of cards with another version hold up none behind them (its lists never end: $endlessly)",
  async ({ endlessly }) => {
    endless = endlessly;
    const many = Array.from({ length: endlessly ? 30 : 600 }, (_, at) => `a-${at}`);
    has = { ...Object.fromEntries(many.map((rkey) => [rkey, OTHER])), z: CID };
    await send("z");
    await postgres.sql(
      database,
      `INSERT INTO appview.record (did, collection, rkey, cid, rev, value, unconfirmed, indexed_at)
       SELECT '${ADA}', '${CARD.$type}', rkey, '${CID}', '${OLD}', '{}', true, now() - interval '1 hour'
         FROM unnest('{${many.join(",")}}'::text[]) AS rkey`,
    );
    startApi();
    await until(async () => {
      // Its next turn, without the wait.
      if (endlessly) await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
      return (await postgres.sql(database, "SELECT unconfirmed FROM appview.record WHERE rkey = 'z'")) === "f";
    }, 100_000);
  },
  120_000,
);

test("while the PDS is away a member keeps the cards they had; one that came back stays unseen until it answers", async () => {
  await send(KEPT, { again: false });
  await send(KEPT);
  await send(LATER);
  expect(await rows()).toBe(`${KEPT},${LATER} unseen`);
  away = true;
  startApi();
  await until(() => asked.length > 0);
  await Bun.sleep(300);
  expect([await rows(), await dueCount()]).toEqual([`${KEPT},${LATER} unseen`, 1]);
  away = false;
  await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
  await until(async () => (await rows()) === `${KEPT},${LATER}` && (await dueCount()) === 0);
}, 40_000);

test.each([
  ["fails", () => new Response(null, { status: 502 })],
  ["is a refusal of another kind", () => Response.json({ error: "InvalidRequest" }, { status: 400 })],
  ["is no record", () => Response.json({ records: [] })],
])(
  "an answer for the card that %s neither shows nor removes it",
  async (_what, answer) => {
    await send(KEPT);
    unclear = answer;
    startApi();
    const tried = () => postgres.sql(database, "SELECT attempts FROM appview.comparison_due");
    await until(async () => asked.length >= 2 && (await tried()) === "1");
    await Bun.sleep(300);
    expect([await rows(), await dueCount()]).toEqual([`${KEPT} unseen`, 1]);
  },
  30_000,
);

test("an answer from before Tap sent the card once more shows nothing", async () => {
  await send(KEPT);
  meanwhile = async () => {
    await send(KEPT, { deleted: true, rev: NOW });
    await send(KEPT);
    // Not due for a while, so nothing but the first answer could show it.
    await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now() + interval '1 hour'");
  };
  startApi();
  await until(() => asked.length >= 3);
  await Bun.sleep(500);
  expect([await rows(), await dueCount()]).toEqual([`${KEPT} unseen`, 1]);
}, 30_000);

test("many events sent again are one reading of each repo, two requests at once, and not all accounts together", async () => {
  const dids = Array.from(
    { length: 45 },
    (_, i) => `did:plc:${"b".repeat(22)}${"abcdefg"[Math.floor(i / 7)]}${"abcdefg"[i % 7]}`,
  );
  for (const did of dids) for (const rkey of [KEPT, GONE, KEPT, GONE]) await send(rkey, { did });
  // Tap sent what deleted it right behind: nothing is left to ask.
  await send(GONE, { deleted: true, rev: NOW });
  await send(GONE);
  await send(GONE, { deleted: true, rev: NOW });
  // Right before the time of the next look, which would come on top of the one at the start.
  await Bun.sleep(10_000 - ((Date.now() + 1_000) % 10_000));
  startApi();
  await until(async () => (await dueCount()) === 0, 50_000);
  expect(await postgres.sql(database, "SELECT count(*) FROM appview.record WHERE NOT unconfirmed")).toBe("45");
  const perAccount = Map.groupBy(asked, ({ did }) => did);
  expect([...perAccount.keys()].toSorted()).toEqual(dids.toSorted());
  // The revision before and after, and each card.
  expect(new Set([...perAccount.values()].map((requests) => requests.length))).toEqual(new Set([4]));
  expect(most).toBeLessThanOrEqual(2);
  // Twenty accounts at each look, and nine seconds between two at the least.
  const began = [...perAccount.values()].map(([first]) => first?.at ?? 0);
  for (const from of began)
    expect(began.filter((at) => at >= from && at < from + 8_000).length).toBeLessThanOrEqual(20);
}, 90_000);

test("the API's login can show no record but a marked one, with the very CID, and changes none itself", async () => {
  await send(KEPT, { again: false });
  await send(GONE);
  const version = await postgres.sql(database, "SELECT version FROM appview.comparison_due");
  const settle = async (rkey: string, asOf: string, rev: string, found: string | null, repo: string | null = AFTER) => {
    const [row] = await backend<{ settled: string | null }[]>`
      SELECT appview.settle_unconfirmed(${ADA}, ${asOf}, ${CARD.$type}, ${rkey}, ${rev}, ${repo}, ${found}) AS settled`;
    return row?.settled;
  };
  expect(await settle(KEPT, version, OLD, null)).toBeNull();
  expect(await settle(GONE, version, NOW, CID)).toBeNull();
  expect(await settle(GONE, crypto.randomUUID(), OLD, CID)).toBeNull();
  expect(await settle(GONE, version, OLD, OTHER)).toBe("changed");
  // No revision, none that is one, one from before the record, and for a record that is there one from before the delete.
  for (const repo of [null, "", "zzzzzzzzzzzzz", "3n3nteahpxc2c"]) {
    expect(await settle(GONE, version, OLD, null, repo)).toBeNull();
    expect(await settle(GONE, version, OLD, CID, repo)).toBeNull();
  }
  expect(await settle(GONE, version, OLD, CID, NOW)).toBeNull();
  expect(await rows()).toBe(`${KEPT},${GONE} unseen`);
  const refused = await backend`UPDATE appview.record SET unconfirmed = false`.then(
    () => "allowed",
    (error: { errno?: string }) => error.errno,
  );
  expect(refused).toBe("42501");
  expect(await settle(GONE, version, OLD, null)).toBe("removed");
  expect(await postgres.sql(database, "SELECT rev FROM appview.deletion")).toBe(AFTER);
  expect(await rows()).toBe(KEPT);
});

test("a member whose page has another content now is not found by the old one, nor by its absence", async () => {
  await send("self", { again: false, collection: "sh.unset.actor.profile" });
  const people = createAppviewIndex(backend);
  const found = async () => (await people.people(null, 10, [])).length;
  expect(await found()).toBe(1);
  await send("self", { collection: PAGE_COLLECTION });
  page = OTHER;
  startApi();
  let most = 0;
  const looking = performance.now() + 3_000;
  while (performance.now() < looking) {
    most = Math.max(most, await found());
    await Bun.sleep(5);
  }
  expect(asked.length).toBeGreaterThan(2);
  expect([most, await rows(), await dueCount()]).toEqual([0, "self,self unseen", 1]);
  page = undefined;
  await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
  await until(async () => (await rows()) === "self");
}, 30_000);

test.each([
  { how: "asked for by itself", cards: 0 },
  { how: "among more than are asked for singly", cards: 30 },
])(
  "a page for fewer people, $how, stays when its PDS is at a state from before the last delete and has none",
  async ({ cards }) => {
    await send("self", { again: false, collection: "sh.unset.actor.profile" });
    await send("self", { collection: PAGE_COLLECTION });
    await postgres.sql(
      database,
      `UPDATE appview.record SET value = '{"visibility":"owner-only"}' WHERE collection = '${PAGE_COLLECTION}'`,
    );
    // Not there either, and gone by the word of any state that is not from before them.
    for (let at = 0; at < cards; at++) await send(`card-${at}`);
    revision = NOW;
    startApi();
    await until(async () => asked.length >= 3 && (await rows()) === "self,self unseen");
    await Bun.sleep(300);
    expect([await rows(), await dueCount()]).toEqual(["self,self unseen", 1]);
    expect(await createAppviewIndex(backend).people(null, 10, [])).toEqual([]);
    // Once it is no longer behind, its word counts.
    revision = AFTER;
    await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now()");
    await until(async () => (await rows()) === "self");
  },
  40_000,
);

test.each([
  { waiting: 1, how: "one card" },
  { waiting: 30, how: "more than are asked for singly" },
])(
  "a member with more cards than are read at once has $how confirmed",
  async ({ waiting }) => {
    const keys = Array.from({ length: waiting }, (_, at) => `card-${at}`);
    has = Object.fromEntries(keys.map((rkey) => [rkey, CID]));
    for (const rkey of keys) await send(rkey);
    endless = true;
    startApi();
    const shown = "SELECT count(*) FROM appview.record WHERE NOT unconfirmed";
    await until(
      async () => Number(await postgres.sql(database, shown)) === waiting && (await dueCount()) === 0,
      40_000,
    );
  },
  60_000,
);

/** Accounts at a server that does not answer, and one elsewhere that comes after them. */
async function slowServer() {
  const slow = ["b", "c", "d"].map((letter) => `did:plc:${letter.repeat(24)}`);
  for (const did of slow) await send(KEPT, { did });
  await postgres.sql(database, "UPDATE appview.comparison_due SET due_at = now() - interval '1 minute'");
  await send(KEPT);
  host = (did) => (did === ADA ? "127.0.0.1" : "localhost");
  const answers = Promise.withResolvers<void>();
  let [now, atOnce] = [0, 0];
  meanwhile = async function wait(): Promise<void> {
    meanwhile = wait;
    if (asked.at(-1)?.did === ADA) return;
    atOnce = Math.max(atOnce, ++now);
    await answers.promise;
    now--;
  };
  return { answers, atOnce: () => atOnce };
}

test("a server that does not answer holds up its own members alone, and each of them gets their turn", async () => {
  const { answers, atOnce } = await slowServer();
  startApi();
  await until(async () => (await rows()).split(",").includes(KEPT));
  expect(atOnce()).toBe(1);
  answers.resolve();
  await until(async () => (await rows()) === [KEPT, KEPT, KEPT, KEPT].join(","));
}, 40_000);

test("our own server, where most members are, may have every place", async () => {
  const { answers, atOnce } = await slowServer();
  startApi(["localhost"]);
  await until(() => atOnce() === 2);
  answers.resolve();
  await until(async () => (await rows()) === [KEPT, KEPT, KEPT, KEPT].join(","));
}, 40_000);
