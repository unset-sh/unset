// The page job in processes of its own, over real Postgres and Valkey: what a member saved reaches their audience
// whatever happens to the process, the queue, the clock or the PDS, and nobody else can take it back. The PDS is in
// memory, or a real one with SPACES_PDS set (libs/atproto/accounts.check.ts). Fails, never skips, without PGHOST,
// PGUSER, VALKEY_URL and VALKEY_PASSWORD.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Connection } from "@unset-sh/server-kit";
import type { Did } from "../domains/identity/index.ts";
import type { CardRepo } from "../domains/page/card-repo.ts";
import { CARD_COLLECTION } from "../domains/page/public-page.ts";
import { PAGE_COLLECTION } from "../domains/page/visibility.ts";
import { AUDIENCE_SPACES } from "../domains/profile/audience.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { callsTo, type PdsMember, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { createProfileLevels } from "../libs/postgres/authorizer.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { clientOf } from "../libs/valkey/client.ts";
import type { PageAppOptions } from "./test-page-app.ts";

const url = process.env.VALKEY_URL;
const password = process.env.VALKEY_PASSWORD;
if (!url || !password) throw new Error("page-job.integration.test.ts needs VALKEY_URL and VALKEY_PASSWORD");
const VALKEY = { url, password, timeoutMs: 1_000 };
const valkey = clientOf(VALKEY);

const KEY = "3jzfcijpj2z2a";
const NOW = "2026-12-22T12:00:00.000Z";
const FRIENDS = AUDIENCE_SPACES.friends;
/** Long enough for the job's five-second look and a stalled job's takeover, on a loaded machine. */
const SOON_MS = 30_000;

let postgres: TestPostgres;
let database: string;
let connection: Connection;
let pool: Pool;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;
let pds: TestPds;
let prefix: string;
let members: PdsMember[] = [];
const ends: (() => Promise<unknown>)[] = [];
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  connection = await postgres.connectionAs(database, "backend");
  pool = await postgres.connectAs(database, "backend");
  signedIn = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
}, 60_000);
afterAll(async () => {
  valkey.close();
  await signedIn?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  prefix = `page-test-${crypto.randomUUID()}`;
  members = [];
  pds = await startTestPds();
  await sql("DELETE FROM appview.page_change; DELETE FROM app.page_unpublished; DELETE FROM app.oauth_session");
});
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
  await pds.stop();
  await wipe();
});

/** Every key the queue has, gone, as after a lost volume. */
async function wipe() {
  const keys = (await valkey.send("KEYS", [`${prefix}:*`])) as string[];
  if (keys.length > 0) await valkey.send("DEL", keys);
  return keys.length;
}

/** The page job as a process, with what it logged. Start it once every member is made. */
function start(copy: string, more: Partial<PageAppOptions> = {}) {
  const options: PageAppOptions = {
    postgres: connection,
    valkey: VALKEY,
    prefix,
    pds: pds.url,
    members,
    copy,
    ...more,
  };
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/test-page-app.ts`], {
    env: { PATH: process.env.PATH ?? "", PAGE_APP: JSON.stringify(options) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const lines: Record<string, unknown>[] = [];
  void (async () => {
    let rest = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      const [last = "", ...whole] = (rest + chunk).split("\n").toReversed();
      rest = last;
      for (const line of whole.toReversed()) lines.push(JSON.parse(line) as Record<string, unknown>);
    }
  })();
  const kill = async () => {
    child.kill("SIGKILL");
    await child.exited;
  };
  ends.push(kill);
  return {
    kill,
    pause: () => child.kill("SIGSTOP"),
    resume: () => child.kill("SIGCONT"),
    terminate: () => {
      child.kill("SIGTERM");
      return child.exited;
    },
    prompt: (did: Did) => {
      void child.stdin.write(`${did}\n`);
      return child.stdin.flush();
    },
    logged: (event: string) => lines.filter((line) => line.event === event),
  };
}

const card = (text: string) => ({ $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text } });
type Writes = Parameters<CardRepo["applyWrites"]>[1];

/** A member with a public page and one card for friends, which no friend has been given yet. */
async function member() {
  const made = await pds.newMember();
  members.push(made);
  await signedIn.signIn(made.did);
  const { did } = made;
  const call = callsTo(pds.url, [made]);
  const stores = {
    open: createCardRepo(call),
    closed: createSpaceCardRepo(call),
    friends: createSpaceCardRepo(call, FRIENDS),
  };
  const batch = async (store: CardRepo, writes: Writes) => {
    const head = await store.latestCommit(did);
    if (!head.ok) throw new Error(head.failure);
    const saved = await store.applyWrites(did, writes, head.cid);
    if (!saved.ok) throw new Error(saved.failure);
  };
  const page = (more: object) => ({ $type: PAGE_COLLECTION, createdAt: NOW, ...more });
  await batch(stores.open, [
    { op: "create", collection: PAGE_COLLECTION, rkey: "self", record: page({ visibility: "public" }) },
  ]);
  await batch(stores.closed, [
    { op: "create", collection: CARD_COLLECTION, rkey: KEY, record: card("first") },
    {
      op: "create",
      collection: PAGE_COLLECTION,
      rkey: "self",
      record: page({ cards: [{ uri: `at://${did}/${CARD_COLLECTION}/${KEY}`, visibility: "friends" }] }),
    },
  ]);
  const owe = async () => {
    await createPageUnpublished(pool).expect(did);
    await createPageChanges(pool).enqueue(did);
  };
  return {
    did,
    /** What a request leaves in Postgres when it goes no further than its first half. */
    owe,
    /** The member's new words, saved as far as that. */
    save: async (text: string) => {
      await batch(stores.closed, [{ op: "update", collection: CARD_COLLECTION, rkey: KEY, record: card(text) }]);
      await owe();
    },
    /** What the friends' space holds: each card's words. */
    friendsHave: async () => {
      const listed = await stores.friends.listRecords(did, CARD_COLLECTION);
      if (!listed.ok) throw new Error(listed.failure);
      return listed.records.map(({ value }) => (value as ReturnType<typeof card>).content.text);
    },
  };
}
type Member = Awaited<ReturnType<typeof member>>;

const queued = async ({ did }: Member) =>
  (await sql(`SELECT count(*) FROM appview.page_change WHERE did = '${did}'`)) !== "0";
const owed = async ({ did }: Member) =>
  (await sql(`SELECT count(*) FROM app.page_unpublished WHERE did = '${did}'`)) !== "0";
/** Passes the time until every page's next try. */
const makeDue = () => sql("UPDATE appview.page_change SET due_at = now()");

async function until(holds: () => Promise<boolean> | boolean, ms = SOON_MS) {
  const end = performance.now() + ms;
  while (!(await holds())) {
    if (performance.now() > end) throw new Error(`not within ${ms} ms: ${holds.toString()}`);
    await Bun.sleep(50);
  }
}
/** The friends have these words once, and nothing is left to do. */
async function settles(who: Member, text: string) {
  await until(async () => !(await queued(who)));
  expect(await who.friendsHave()).toEqual([text]);
  expect(await owed(who)).toBe(false);
}

test("a change whose process died before it told the queue is finished by the next process", async () => {
  const alice = await member();
  await alice.owe();
  start("next");
  await settles(alice, "first");
}, 60_000);

test("a publication that nothing queued is found and finished", async () => {
  const alice = await member();
  const app = start("only");
  // The start looks at every member's page once.
  await until(() => app.logged("authz.levels").length > 0);
  await until(async () => !(await queued(alice)));
  await alice.save("second");
  await sql(`DELETE FROM appview.page_change;
    UPDATE app.page_unpublished SET since = now() - interval '2 minutes'`);
  await until(async () => !(await owed(alice)));
  expect(await alice.friendsHave()).toEqual(["second"]);
}, 60_000);

test("a request's prompt has its page done at once, without waiting for the next look", async () => {
  const alice = await member();
  const app = start("only");
  await until(() => app.logged("authz.levels").length > 0);
  const waits: number[] = [];
  for (const text of ["one", "two", "three"]) {
    await alice.save(text);
    const from = performance.now();
    await app.prompt(alice.did);
    await settles(alice, text);
    waits.push(performance.now() - from);
  }
  // Three looks in a row would take ten seconds.
  expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeLessThan(8_000);
}, 60_000);

test("a worker killed in the middle leaves its job to another, although its key still holds the queue", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const first = start("first");
  await held.reached;
  await first.kill();
  expect(await queued(alice)).toBe(true);
  expect((await valkey.send("KEYS", [`${prefix}:page:de:*`])) as string[]).not.toEqual([]);
  const second = start("second");
  await makeDue();
  await second.prompt(alice.did);
  await settles(alice, "first");
}, 90_000);

test("a worker killed after its write landed: the next one finds it, and writes no second copy", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("after", FRIENDS);
  const first = start("first");
  await held.reached;
  await first.kill();
  const landed = await alice.friendsHave();
  start("second");
  await makeDue();
  await settles(alice, "first");
  expect(landed.length).toBeLessThanOrEqual(1);
}, 90_000);

test("words saved while an older try is waiting, at work, or behind its back-off are the ones that stay", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const app = start("only");
  await held.reached;
  // At work: its try has read the old words and waits to write them.
  await alice.save("second");
  await app.prompt(alice.did);
  held.release();
  await settles(alice, "second");
  // Behind its back-off.
  pds.setDown(true);
  await alice.owe();
  await app.prompt(alice.did);
  await until(() => app.logged("page.sync_failed").length > 0);
  pds.setDown(false);
  await alice.save("third");
  await app.prompt(alice.did);
  await settles(alice, "third");
  // Completed.
  await alice.save("fourth");
  await app.prompt(alice.did);
  await settles(alice, "fourth");
}, 90_000);

test("a change made at the moment an older try finishes is not taken off with it", async () => {
  const alice = await member();
  await alice.owe();
  const app = start("only");
  await settles(alice, "first");
  await alice.save("second");
  // The last space a card for friends is written to: once this has landed, all that is left is to say it is done.
  const held = pds.holdNext("after", AUDIENCE_SPACES.chosen);
  await app.prompt(alice.did);
  await held.reached;
  await alice.save("third");
  held.release();
  await settles(alice, "third");
}, 90_000);

test("a queue emptied twice, once while it recovers, loses no page", async () => {
  const [alice, bob] = [await member(), await member()];
  const held = pds.holdNext("before", FRIENDS);
  await alice.owe();
  start("only");
  await held.reached;
  await bob.owe();
  expect(await wipe()).toBeGreaterThan(0);
  await until(async () => ((await valkey.send("KEYS", [`${prefix}:*`])) as string[]).length > 0);
  await wipe();
  held.release();
  await makeDue();
  await settles(alice, "first");
  await settles(bob, "first");
}, 90_000);

test("two copies of the API do each page once at a time, and every page", async () => {
  const pages = [];
  for (let n = 0; n < 6; n += 1) pages.push(await member());
  const copies = [start("one"), start("two")];
  for (const text of ["second", "third"]) {
    for (const page of pages) {
      await page.save(text);
      await Promise.all(copies.map((copy) => copy.prompt(page.did)));
    }
    for (const page of pages) await settles(page, text);
  }
  // Two at one page would have refused each other's batch.
  expect(pds.batches.filter(({ status }) => status !== 200)).toEqual([]);
  for (const copy of copies) expect(copy.logged("page.sync_failed")).toEqual([]);
}, 120_000);

test("a process that slept past its lock and lost its page to another changes nothing when it wakes", async () => {
  const alice = await member();
  await alice.owe();
  const slow = start("slow");
  await settles(alice, "first");
  await alice.save("second");
  const held = pds.holdNext("before", FRIENDS);
  await slow.prompt(alice.did);
  await held.reached;
  slow.pause();
  // The network drops its connections, so Postgres gives the page's lock to whoever asks.
  await sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name LIKE 'slow%'");
  await alice.save("third");
  start("quick");
  await settles(alice, "third");
  const before = pds.batches.length;
  held.release();
  slow.resume();
  await until(() => pds.batches.length > before);
  await Bun.sleep(3_000);
  expect(await alice.friendsHave()).toEqual(["third"]);
}, 90_000);

test("a PDS that stays away wears nothing out: the page is counted, reported, and done once it is back", async () => {
  const alice = await member();
  pds.setDown(true);
  await alice.owe();
  const app = start("only");
  for (let tries = 1; tries <= 9; tries += 1) {
    await until(() => app.logged("page.sync_failed").length >= tries);
    await makeDue();
    await app.prompt(alice.did);
  }
  await until(() => app.logged("page.stuck").length > 0);
  expect(app.logged("page.stuck")[0]).toMatchObject({ level: "error", attempt: 8 });
  expect(await createPageChanges(pool).stuck()).toBe(1);
  expect(await queued(alice)).toBe(true);
  pds.setDown(false);
  await makeDue();
  await settles(alice, "first");
  expect(await createPageChanges(pool).stuck()).toBe(0);
}, 120_000);

test.each([-3, 3])(
  "a process whose clock is %i days off tries again when Postgres says so",
  async (days) => {
    const [alice, bob] = [await member(), await member()];
    pds.setDown(true);
    await alice.owe();
    const app = start("wrong", { clockMs: days * 24 * 60 * 60_000 });
    const tries = () => sql(`SELECT attempts FROM appview.page_change WHERE did = '${alice.did}'`);
    await until(async () => (await tries()) === "1");
    // Two more looks: the next try is half a minute away by the only clock that counts.
    await Bun.sleep(11_000);
    expect(await tries()).toBe("1");
    pds.setDown(false);
    await makeDue();
    await settles(alice, "first");
    await bob.owe();
    await app.prompt(bob.did);
    await settles(bob, "first");
  },
  90_000,
);

test("an outage of Postgres is over once it is over: the job goes on, and nothing counts as given up", async () => {
  const alice = await member();
  const app = start("only");
  await until(() => app.logged("authz.levels").length > 0);
  await alice.owe();
  await sql("ALTER TABLE appview.page_change RENAME TO away");
  // Longer than a job's five attempts take.
  await until(() => app.logged("page.look_failed").length >= 5);
  await sql("ALTER TABLE appview.away RENAME TO page_change");
  await settles(alice, "first");
  expect(app.logged("jobs.exhausted")).toEqual([]);
}, 90_000);

test("a member erased while a try reads their page is not opened, published or remembered by it", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", "com.atproto.repo.getRecord");
  const app = start("only");
  await held.reached;
  await createMemberRows(pool).forget({ did: alice.did, userId: crypto.randomUUID(), sessionIds: [] });
  await createProfileLevels(pool).forgetMember(alice.did);
  held.release();
  await until(() => app.logged("page.sync_failed").length + app.logged("page.sync_done").length > 0);
  await makeDue();
  await until(async () => !(await queued(alice)));
  expect(await owed(alice)).toBe(false);
  expect(await alice.friendsHave()).toEqual([]);
  expect(await sql(`SELECT count(*) FROM app.profile_level WHERE did = '${alice.did}'`)).toBe("0");
}, 90_000);

/** The page queue of the release before this one: its worker leases a page by the due time and knows no version. */
const older = {
  take: async () =>
    (
      await sql(`UPDATE appview.page_change SET due_at = now() + interval '5 minutes'
        WHERE did IN (SELECT did FROM appview.page_change WHERE due_at <= now() ORDER BY due_at LIMIT 10 FOR UPDATE SKIP LOCKED)
        RETURNING did || ' ' || due_at::text`)
    )
      .split("\n")
      .filter((row) => row !== "")
      .map((row) => {
        const [did = "", ...lease] = row.split(" ");
        return { did, lease: lease.join(" ") };
      }),
  done: ({ did, lease }: { did: string; lease: string }) =>
    sql(`DELETE FROM appview.page_change WHERE did = '${did}' AND due_at = '${lease}'::timestamptz`),
};

test("beside the older release's worker each page has one of them at it, and what that one skips is still done", async () => {
  const alice = await member();
  await alice.owe();
  const [taken] = await older.take();
  if (taken === undefined) throw new Error("the older worker found nothing");
  const app = start("new");
  await until(() => app.logged("authz.levels").length > 0);
  await app.prompt(alice.did);
  await Bun.sleep(6_000);
  expect(await alice.friendsHave()).toEqual([]);
  // It knows no owed publication, so it ends the page with the friends still without their card.
  await older.done(taken);
  await sql("UPDATE app.page_unpublished SET since = now() - interval '2 minutes'");
  await until(async () => !(await owed(alice)));
  expect(await alice.friendsHave()).toEqual(["first"]);
}, 90_000);

test("the older release takes over a page this one was killed at, and this one leaves alone what that one has", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const app = start("new");
  await held.reached;
  await app.kill();
  expect(await older.take()).toEqual([]);
  await makeDue();
  expect(await older.take()).toMatchObject([{ did: alice.did }]);
}, 60_000);

test("stopping lets the page at work finish or leaves it to the next process", async () => {
  const alice = await member();
  await alice.owe();
  const held = pds.holdNext("before", FRIENDS);
  const app = start("first");
  await held.reached;
  const stopped = app.terminate();
  held.release();
  expect(await stopped).toBe(0);
  start("second");
  await makeDue();
  await settles(alice, "first");
}, 60_000);
