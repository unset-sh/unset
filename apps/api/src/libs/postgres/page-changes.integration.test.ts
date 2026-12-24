// The queue of pages (page-changes.ts) against real Postgres, as `backend`: a try is counted before it starts, only the
// try that finished takes its page off, and whatever asked for the page meanwhile is still there afterwards.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createPageChanges, STUCK_TRIES } from "./page-changes.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp" as Did;
const OTHER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
let postgres: TestPostgres;
let database: string;
let queue: ReturnType<typeof createPageChanges>;

const sql = (text: string) => postgres.sql(database, text);
const begin = async () => {
  const change = await queue.begin(DID);
  if (change === null) throw new Error("the page was not due");
  return change;
};
/** The queued pages, and how many tries each has had. */
const queued = () => sql("SELECT did || ':' || attempts FROM appview.page_change ORDER BY did");
/** Seconds until the page's next try, to the nearest ten: some time passes between the try and this look. */
const wait = async () =>
  Number(
    await sql(
      `SELECT 10 * round(extract(epoch FROM due_at - now()) / 10) FROM appview.page_change WHERE did = '${DID}'`,
    ),
  );
const makeDue = () => sql("UPDATE appview.page_change SET due_at = now()");

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  queue = createPageChanges(await postgres.connectAs(database, "backend", 2));
});
afterAll(() => postgres.stop());
beforeEach(() =>
  sql(`DELETE FROM appview.page_change; DELETE FROM app.oauth_session; DELETE FROM app.profile_level;
    DELETE FROM app.erased_member; DELETE FROM app.erasure_pending; DELETE FROM auth.account; DELETE FROM auth."user"`),
);

/** What the release before this one writes: its indexer and API queue a page, its worker leases one, by time alone. */
const byOlderRelease = {
  queue: () =>
    sql(`INSERT INTO appview.page_change (did) VALUES ('${DID}')
      ON CONFLICT (did) DO UPDATE SET due_at = now(), attempts = 0`),
  lease: () => sql(`UPDATE appview.page_change SET due_at = now() + interval '5 minutes' WHERE did = '${DID}'`),
};

describe("a try at a queued page", () => {
  test("says how long the page has been owed its work", async () => {
    await queue.enqueue(DID);
    await sql("UPDATE appview.page_change SET owed_since = now() - interval '40 days'");
    expect((await begin()).owedSeconds).toBe(40 * 86_400);
  });

  test("counts before it starts, keeps others away, and takes the page off once it is done", async () => {
    await queue.enqueue(DID);
    expect(await queue.due(10)).toEqual([DID]);
    const change = await begin();
    expect(change.tries).toBe(1);
    expect(await queue.due(10)).toEqual([]);
    expect(await queue.begin(DID)).toBeNull();
    expect(await queued()).toBe(`${DID}:1`);
    await queue.done(change);
    expect(await queued()).toBe("");
  });

  test("that never ends is followed by another, later each time, for as long as it takes", async () => {
    await queue.enqueue(DID);
    const waits: number[] = [];
    for (let tries = 0; tries < 32; tries += 1) {
      await makeDue();
      await begin();
      waits.push(await wait());
    }
    expect(waits.slice(0, 9)).toEqual([30, 60, 120, 240, 480, 960, 1_920, 3_840, 3_840]);
    expect(waits.slice(28)).toEqual([3_840, 21_600, 21_600, 21_600]);
  });

  test("that was overtaken by a later try takes nothing from it", async () => {
    await queue.enqueue(DID);
    const slow = await begin();
    await makeDue();
    const later = await begin();
    await queue.done(slow);
    expect(await queued()).toBe(`${DID}:2`);
    await queue.done(later);
    expect(await queued()).toBe("");
  });

  test.each([
    ["a member's change", () => queue.enqueue(DID)],
    ["the older release's change", byOlderRelease.queue],
    ["the older release's worker", byOlderRelease.lease],
  ] as const)("leaves the page queued for %s that came while it ran", async (_what, meanwhile) => {
    await queue.enqueue(DID);
    const change = await begin();
    await meanwhile();
    await queue.done(change);
    expect(await queued()).toMatch(new RegExp(`^${DID}:[01]$`));
  });

  test("a page asked for again is due at once, and keeps its count", async () => {
    await queue.enqueue(DID);
    await begin();
    await queue.enqueue(DID);
    expect(await queue.due(10)).toEqual([DID]);
    expect((await begin()).tries).toBe(2);
  });
});

test("the longest waiting pages come first, no more than asked for", async () => {
  await sql(`INSERT INTO appview.page_change (did, due_at) VALUES
    ('${DID}', now() - interval '1 minute'), ('${OTHER}', now() - interval '2 minutes')`);
  expect(await queue.due(1)).toEqual([OTHER]);
  expect(await queue.due(2)).toEqual([OTHER, DID]);
});

const signIn = (did: Did) =>
  sql(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`);

test("a page counts as stuck after so many tries, and stays queued", async () => {
  await signIn(DID);
  await queue.enqueue(DID);
  for (let tries = 1; tries <= STUCK_TRIES; tries += 1) {
    expect((await queue.waiting()).stuck).toBe(0);
    await makeDue();
    await begin();
  }
  expect((await queue.waiting()).stuck).toBe(1);
  expect(await queued()).toBe(`${DID}:${STUCK_TRIES}`);
});

test("a page with only pictures left is tried less and less often after a day of tries, and then calls for nobody", async () => {
  await signIn(DID);
  await queue.enqueue(DID);
  const days = async () => Math.round((await wait()) / 86_400);
  const tryAt = async (attempts: number) => {
    await sql(`UPDATE appview.page_change SET attempts = ${attempts - 1}`);
    await makeDue();
    await queue.rarely(await begin());
  };
  await tryAt(29);
  expect([await days(), (await queue.waiting()).stuck]).toEqual([0, 1]);
  const waits: unknown[] = [];
  for (const at of [30, 31, 32, 35, 36, 90]) {
    await tryAt(at);
    waits.push(await days());
  }
  expect(waits).toEqual([1, 2, 4, 32, 32, 32]);
  expect(await queue.waiting()).toEqual({ stuck: 0, oldestS: 0 });
  // Whoever changes something has it looked at now, also while a try is under way.
  await queue.enqueue(DID);
  expect(await queue.due(10)).toEqual([DID]);
  const change = await begin();
  await queue.enqueue(DID);
  await queue.rarely(change);
  expect(await queue.due(10)).toEqual([DID]);
});

describe("how long the oldest page has waited", () => {
  /** As if `time` had gone by. */
  const pass = (time: string) => sql(`UPDATE appview.page_change SET owed_since = owed_since - interval '${time}'`);
  const oldestS = async () => (await queue.waiting()).oldestS;

  test("counts from when it was queued, whether nobody looks or every try fails, and starts again once one is done", async () => {
    expect(await oldestS()).toBe(0);
    await signIn(DID);
    await queue.enqueue(DID);
    await pass("2 hours");
    expect(await oldestS()).toBe(7_200);
    await begin();
    await makeDue();
    const last = await begin();
    await queue.enqueue(DID);
    expect(await oldestS()).toBe(7_200);
    // Asked for again meanwhile, so it stays, and what it is owed is new.
    await queue.done(last);
    expect(await queued()).toBe(`${DID}:2`);
    expect(await oldestS()).toBe(0);
  });

  test("leaves out a page confirmed to wait for its member's sign-in, and one being erased, but no other", async () => {
    await queue.enqueue(DID);
    await pass("2 hours");
    // Nobody has looked at it yet.
    expect(await oldestS()).toBe(7_200);
    const change = await begin();
    // The try goes on, or its process died: nobody has said what the page still needs.
    expect(await oldestS()).toBe(7_200);
    await queue.waits(change);
    expect(await oldestS()).toBe(0);
    await signIn(DID);
    expect(await oldestS()).toBe(7_200);
    await sql(`DELETE FROM app.oauth_session`);
    expect(await oldestS()).toBe(0);
    await queue.unread(DID);
    expect(await oldestS()).toBe(7_200);
    await sql(`INSERT INTO app.erasure_pending (did, next_at) VALUES ('${DID}', now())`);
    expect(await oldestS()).toBe(0);
  });

  test.each([
    ["the API", () => queue.enqueue(DID)],
    ["the indexer of this or the release before", byOlderRelease.queue],
  ])("counts a page that waited for a sign-in again once %s asks for it", async (_who, ask) => {
    await queue.enqueue(DID);
    await queue.waits(await begin());
    await pass("2 hours");
    expect(await oldestS()).toBe(0);
    await ask();
    const owed = await oldestS();
    expect(owed).toBeGreaterThan(0);
    await makeDue();
    await begin();
    expect(await oldestS()).toBeGreaterThanOrEqual(owed);
  });

  test("counts from the next try on when a page that waited is tried again, and a try overtaken confirms nothing", async () => {
    await queue.enqueue(DID);
    const first = await begin();
    await queue.waits(first);
    await sql(`UPDATE appview.page_change SET owed_since = owed_since - interval '2 days',
      due_at = due_at - interval '1 day', sign_in_awaited = sign_in_awaited - interval '1 day'`);
    expect(await oldestS()).toBe(0);
    await begin();
    expect(await oldestS()).toBe(0);
    await pass("2 hours");
    await queue.waits(first);
    expect(await oldestS()).toBe(7_200);
  });
});

test("without a comparison of the index, sweep queues every signed-in member once, and leaves what is queued as it is", async () => {
  for (const did of [DID, OTHER])
    await sql(
      `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
    );
  await sql(`INSERT INTO appview.page_change (did, attempts) VALUES ('${DID}', 3)`);
  await queue.sweep(false);
  await queue.sweep(false);
  expect(await queued()).toBe(`${DID}:3\n${OTHER}:0`);
});

/** Accounts here, signed in nowhere. */
const accounts = {
  didOf: (letter: string) => `did:plc:${letter.repeat(24)}`,
  make: (letter: string) =>
    sql(`WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
        VALUES ('', encode(sha256('${letter}'), 'hex') || '@did.invalid', false) RETURNING id)
      INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
        SELECT '${accounts.didOf(letter)}', 'atproto', id, now() FROM u`),
};

test("sweep also queues members who are signed in nowhere, until their page's own record confirmed its level", async () => {
  const members = { confirmed: "c", copied: "d", missing: "e", erased: "f" };
  const { didOf, make } = accounts;
  for (const letter of Object.values(members)) await make(letter);
  await sql(`INSERT INTO app.erased_member (did) VALUES ('${didOf(members.erased)}');
    INSERT INTO app.profile_level (did, visibility, verified)
      VALUES ('${didOf(members.confirmed)}', 'public', true), ('${didOf(members.copied)}', 'public', false)`);
  await queue.sweep(false);
  expect(await queued()).toBe(`${didOf(members.copied)}:0\n${didOf(members.missing)}:0`);
});

test("with one, sweep leaves out only the members whose page the index has and whose level is confirmed", async () => {
  const { didOf, make } = accounts;
  const [indexed, unindexed, unconfirmed, hidden, gone, again] = ["g", "h", "i", "j", "k", "l"].map(didOf) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  for (const letter of ["g", "h", "i", "j", "k", "l"]) await make(letter);
  const page = (did: string, rkey = "self") =>
    sql(`INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
      VALUES ('${did}', 'sh.unset.actor.page', '${rkey}', 'c', '3n3nteahpxc2o', '{}')`);
  for (const did of [indexed, unconfirmed, hidden, again]) await page(did);
  // Tap sent it again, and it may be deleted.
  await sql(`UPDATE appview.record SET unconfirmed = true WHERE did = '${again}'`);
  await page(unindexed, "other");
  await sql(`INSERT INTO app.erased_member (did) VALUES ('${gone}');
    INSERT INTO appview.account (did, active, status) VALUES ('${hidden}', false, 'deactivated'), ('${indexed}', true, 'active');
    INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${indexed}', 'public', true),
      ('${unindexed}', 'public', true), ('${unconfirmed}', 'public', false), ('${hidden}', 'public', true), ('${again}', 'public', true)`);
  for (const did of [indexed, hidden])
    await sql(
      `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
    );
  await queue.sweep(true);
  expect(await queued()).toBe([unindexed, unconfirmed, hidden, again].map((did) => `${did}:0`).join("\n"));
});

test("a page in doubt is queued once, its member signed in or not, and nobody else's is", async () => {
  const { didOf, make } = accounts;
  const [away, erasing, erased] = ["m", "n", "o"].map(didOf) as [Did, Did, Did];
  for (const letter of ["m", "n", "o"]) await make(letter);
  await sql(`INSERT INTO app.erasure_pending (did, next_at) VALUES ('${erasing}', now());
    INSERT INTO app.erased_member (did) VALUES ('${erased}')`);
  await queue.doubt(away);
  await sql(`UPDATE appview.page_change SET attempts = 3`);
  for (const did of [away, erasing, erased, didOf("p") as Did]) await queue.doubt(did);
  expect(await queued()).toBe(`${away}:3`);
  await sql(`DELETE FROM app.erasure_pending`);
});

test("a page closed because its PDS is gone calls for nobody once its member is signed out", async () => {
  const { didOf, make } = accounts;
  const did = didOf("q") as Did;
  await make("q");
  const level = (verified: boolean) =>
    sql(`INSERT INTO app.profile_level (did, visibility, verified) VALUES ('${did}', 'owner-only', ${verified})
      ON CONFLICT (did) DO UPDATE SET verified = excluded.verified`);
  await level(true);
  await queue.doubt(did);
  await queue.unread(did);
  await sql(`UPDATE appview.page_change SET attempts = ${STUCK_TRIES}, owed_since = now() - interval '2 hours'`);
  // Not closed yet, so others may still be shown what they should not.
  expect(await queue.waiting()).toEqual({ stuck: 1, oldestS: 7_200 });
  await level(false);
  expect(await queue.waiting()).toEqual({ stuck: 0, oldestS: 0 });
  // It is still looked at.
  await makeDue();
  expect(await queue.due(10)).toEqual([did]);
  await signIn(did);
  expect((await queue.waiting()).stuck).toBe(1);
});
