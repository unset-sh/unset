// One browser, one account, however its sign-ins overlap: which of them counts is decided in Postgres, not by whose
// answer reaches the browser last. Real Better Auth, Postgres, stores, locks and OAuth library, on two API replicas; the
// authorization server and the PDS are stand-ins.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { did as ann, otherDid as bob, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import type { CompleteResult } from "../libs/auth/atproto-plugin.ts";
import { browserKey } from "../libs/atproto/oauth/grant.ts";
import { createAuthDatabase, createSessionSweep } from "../libs/auth/index.ts";
import { createSignInAttempts } from "../libs/auth/sign-in-attempts.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Did } from "../shared/identity/index.ts";
import { grantOver, memberGrants, sessionsOver, silent } from "./test-member-grants.ts";

/** Two browsers' nonces. */
const [BROWSER, OTHER_BROWSER] = [`${"A".repeat(42)}Q`, `${"B".repeat(42)}Q`];

let postgres: TestPostgres;
let database: string;
let server: ReturnType<typeof standInServer>;
const closing: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());
beforeEach(async () => {
  await postgres.empty(database);
  await signUp(sql, ann, bob);
  server = standInServer();
});
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const sql = (text: string) => postgres.sql(database, text);
/** The accounts with a live session, one for each. */
const signedIn = async () => (await sql(`SELECT did FROM auth."session" ORDER BY did`)).split("\n").filter(Boolean);
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

/** One API process. `deleting` runs as a sign-in asks whether the account is being deleted. */
async function replica(deleting: () => Promise<void> = () => Promise.resolve()) {
  const pools: Pool[] = [];
  for (let each = 0; each < 2; each += 1) pools.push(await postgres.connectAs(database, "backend"));
  const [pool, lockPool] = pools as [Pool, Pool];
  const auth = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  closing.push(() => Promise.all([auth.close(), ...pools.map((each) => each.close())]));
  const grants = await memberGrants({ pool, lockPool }, server);
  const sessions = sessionsOver(grants, auth, async () => {
    await deleting();
    return false;
  });
  /** What the member's server sends the browser back with. */
  const answerTo = (started: Awaited<ReturnType<typeof sessions.start>> | "no_session") => {
    if (started === "no_session" || !started.ok) throw new Error("not started");
    return String(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  };
  return {
    /** The browser asks to sign in as `account`, holding the session `held`. */
    start: async (account: Did, held?: string, browser = BROWSER) =>
      answerTo(await sessions.start(account, browser, held)),
    /** What the API says to a start: a refusal has no answer to wait for. */
    asks: async (account: Did, held?: string, browser = BROWSER) => {
      const started = await sessions.start(account, browser, held);
      return started.ok ? "started" : started.reason;
    },
    asksForAccount: async () => {
      const started = await sessions.create(BROWSER);
      return started.ok ? "started" : started.reason;
    },
    reconnect: async (held: string, browser = BROWSER) => answerTo(await sessions.reconnect(bearer(held), browser)),
    /** The first use of the session `id`, read just before. */
    arrives: (id: string, browser: string) => createSignInAttempts(auth).arrive(id, browser),
    /** The callback, for which the member picked `account`. */
    async finish(answer: string, account: Did, held?: string, browser = BROWSER) {
      server.account = account;
      return outcome(await sessions.complete(answer, browser, undefined, undefined, held));
    },
    /** Who the session is, as asked by a browser that sends the nonce `browser`; null: a request that does not say. */
    async whoIs(token: string, browser: string | null = BROWSER) {
      const headers = bearer(token);
      if (browser !== null) headers.set("browser-nonce", browser);
      return (await sessions.current(headers))?.did ?? null;
    },
    /** The hourly pass over sessions and grants (housekeeping.ts). */
    sweep: createSessionSweep(auth, grantOver(grants), grants.storedGrants),
    endAs: async (token: string) => sessions.signOut(bearer(token)),
    /** As web signs a browser out: its open sign-ins end, then its session. */
    async signsOut(token: string, browser: string) {
      await sessions.endSignIns(browser, token);
      const headers = bearer(token);
      headers.set("browser-nonce", browser);
      await sessions.signOut(headers);
    },
    /** Six days pass in which nothing uses the grant of `account`: its access token has run out long ago. */
    async unusedForDays(account: Did) {
      const saved = await grants.sessionStore.get(account);
      if (saved === undefined) throw new Error("no grant is stored");
      const tokenSet = { ...saved.tokenSet, expires_at: new Date(Date.now() - 5 * 24 * 60 * 60_000).toISOString() };
      await grants.sessionStore.set(account, { ...saved, tokenSet });
      await sql(`UPDATE app.oauth_session SET updated_at = now() - interval '6 days' WHERE did = '${account}'`);
    },
    /** How a call for `account` to its server ends. */
    works: async (account: Did) =>
      (await grants.pdsCall(null, account, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true })).kind,
  };
}
const outcome = (result: CompleteResult) => (result.ok ? result.sessionToken : { refused: result.reason });
const token = (answer: ReturnType<typeof outcome>): string => {
  if (typeof answer !== "string") throw new Error(answer.refused);
  return answer;
};

/** Holds the next sign-in at the moment its server has given it tokens. */
function heldAtServer() {
  const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  server.granted = () => {
    server.granted = async () => {};
    reached.resolve();
    return go.promise;
  };
  return { reached: reached.promise, release: () => go.resolve() };
}

describe("two sign-ins in one browser, neither answer there yet", () => {
  test("a second one that starts while the first is finishing ends it: only the second signs in", async () => {
    const [one, two] = [await replica(), await replica()];
    const forAnn = await one.start(ann);
    const held = heldAtServer();
    const late = one.finish(forAnn, ann);
    await held.reached;
    const forBob = await two.start(bob);
    const bobs = token(await two.finish(forBob, bob));
    held.release();
    expect(await late).toEqual({ refused: "replaced" });
    expect(await signedIn()).toEqual([bob]);
    expect(await two.whoIs(bobs)).toBe(bob);
    expect(await one.works(ann)).toBe("auth_dead");
    expect(server.revoked.length).toBe(1);
  });

  test("the first finishing first is refused all the same, and the second still signs in", async () => {
    const [one, two] = [await replica(), await replica()];
    const forAnn = await one.start(ann);
    const forBob = await two.start(bob);
    expect(await one.finish(forAnn, ann)).toEqual({ refused: "replaced" });
    expect(await signedIn()).toEqual([]);
    expect(await two.whoIs(token(await two.finish(forBob, bob)))).toBe(bob);
    expect(await signedIn()).toEqual([bob]);
  });

  test("a session made before the second one started, whose answer had not arrived, ends with that start", async () => {
    const [one, two] = [await replica(), await replica()];
    const anns = token(await one.finish(await one.start(ann), ann));
    // The browser starts again without that session: its answer is still on the way.
    const forBob = await two.start(bob);
    expect(await one.whoIs(anns)).toBeNull();
    // The answer lands, and the second callback brings a session that is over.
    expect(await two.whoIs(token(await two.finish(forBob, bob, anns)))).toBe(bob);
    expect(await signedIn()).toEqual([bob]);
  });

  test("the grant of the account whose last session ended so is revoked by the hourly pass, and another's stays", async () => {
    const api = await replica();
    const held = async () => (await sql("SELECT did FROM app.oauth_session ORDER BY did")).split("\n").filter(Boolean);
    token(await api.finish(await api.start(ann), ann));
    const bobs = token(await api.finish(await api.start(bob), bob));
    expect([await signedIn(), await held()]).toEqual([[bob], [ann, bob].toSorted()]);
    // A grant this young may belong to a sign-in that is still making its session.
    await api.sweep();
    expect(await held()).toEqual([ann, bob].toSorted());
    await sql("UPDATE app.oauth_session SET updated_at = now() - interval '2 hours'");
    const revoked = server.revoked.length;
    await api.sweep();
    expect([await held(), server.revoked.length - revoked]).toEqual([[bob], 1]);
    expect(await api.whoIs(bobs)).toBe(bob);
    expect([await api.works(ann), await api.works(bob)]).toEqual(["auth_dead", "ok"]);
  });

  test("started and finished at once on two replicas, over and over: never more than one account", async () => {
    const [one, two] = [await replica(), await replica()];
    for (let round = 0; round < 15; round += 1) {
      const forAnn = await one.start(ann);
      const late = one.finish(forAnn, ann);
      await Bun.sleep(round);
      const forBob = await two.start(bob);
      const [anns, bobs] = await Promise.all([late, two.finish(forBob, bob)]);
      expect(await two.whoIs(token(bobs))).toBe(bob);
      if (typeof anns === "string") expect(await one.whoIs(anns)).toBeNull();
      else expect(anns).toEqual({ refused: "replaced" });
      expect(await signedIn()).toEqual([bob]);
      await sql(`DELETE FROM auth."session"`);
    }
  }, 60_000);

  test("an account that is new to unset is not made for a sign-in that was ended", async () => {
    await sql(`DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${ann}')`);
    const api = await replica();
    const forAnn = await api.start(ann);
    await api.start(bob);
    expect(await api.finish(forAnn, ann)).toEqual({ refused: "replaced" });
    expect(await sql(`SELECT count(*) FROM auth.account WHERE "accountId" = '${ann}'`)).toBe("0");
  });
});

// Both of these forms were sent before the browser had a session, so neither says whether it has one by now. The first
// request that brings the session does.
describe("a start that was on its way while another tab signed in", () => {
  test("changes nothing once the browser has used its session, and is refused", async () => {
    const [one, two] = [await replica(), await replica()];
    const anns = token(await one.finish(await one.start(ann), ann));
    expect(await one.whoIs(anns)).toBe(ann);
    expect(await two.asks(bob)).toBe("already_signed_in");
    expect(await two.asksForAccount()).toBe("already_signed_in");
    expect(await two.whoIs(anns)).toBe(ann);
    expect(await signedIn()).toEqual([ann]);
    expect(await one.works(ann)).toBe("ok");
    // Whoever is signed in signs out first, and then it may start.
    await one.endAs(anns);
    expect(await two.whoIs(token(await two.finish(await two.start(bob), bob)))).toBe(bob);
  });

  test("goes on when the session has ended elsewhere, or is past its time", async () => {
    const api = await replica();
    for (const over of [`DELETE FROM auth."session"`, `UPDATE auth."session" SET "expiresAt" = now()`]) {
      const anns = token(await api.finish(await api.start(ann), ann));
      expect(await api.whoIs(anns)).toBe(ann);
      await sql(over);
      expect(await api.whoIs(token(await api.finish(await api.start(bob), bob)))).toBe(bob);
      await sql(`DELETE FROM auth."session"; DELETE FROM auth.verification`);
    }
  });

  test("a browser that lost its session is let in again under a new name, and no other browser's account ends", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start(ann), ann));
    expect(await api.whoIs(anns)).toBe(ann);
    expect(await api.asks(bob)).toBe("already_signed_in");
    const answer = await api.start(bob, undefined, OTHER_BROWSER);
    expect(await api.whoIs(token(await api.finish(answer, bob, undefined, OTHER_BROWSER)), OTHER_BROWSER)).toBe(bob);
    expect(await api.whoIs(anns)).toBe(ann);
  });

  test("arriving with the session's first use: the session stays, or it is over; never both accounts", async () => {
    const [one, two] = [await replica(), await replica()];
    for (let round = 0; round < 20; round += 1) {
      const anns = token(await one.finish(await one.start(ann), ann));
      const [who, asked] = await Promise.all([one.whoIs(anns), Bun.sleep(round % 4).then(() => two.asks(bob))]);
      expect([who, asked]).toEqual(who === null ? [null, "started"] : [ann, "already_signed_in"]);
      expect(await two.whoIs(anns)).toBe(who);
      await sql(`DELETE FROM auth."session"; DELETE FROM auth.verification`);
    }
  }, 60_000);
});

// The first page's answer gave the browser one nonce, with which Ann's sign-in started. The second page's answer came
// after her callback had left, so Bob's started with another. Each callback left before the other's answer was there.
describe("two first visits, the second page's answer late, so the browser has had two nonces", () => {
  const [FIRST, LAST] = [BROWSER, OTHER_BROWSER];
  const signInAs = async (api: Awaited<ReturnType<typeof replica>>, who: Did, browser: string) =>
    token(await api.finish(await api.start(who, undefined, browser), who, undefined, browser));

  // A browser with neither account yet: the answer that comes now was asked for by a page it no longer knows of.
  test("the earlier one's answer signs nobody in, and what is under way with the later one goes on", async () => {
    const [one, two] = [await replica(), await replica()];
    const forBob = await two.start(bob, undefined, LAST);
    const anns = await signInAs(one, ann, FIRST);
    expect(await one.whoIs(anns, LAST)).toBeNull();
    expect(await signedIn()).toEqual([]);
    const bobs = token(await two.finish(forBob, bob, undefined, LAST));
    expect(await two.whoIs(bobs, LAST)).toBe(bob);
  });

  test("the browser that has shown one account and then gets the other's answer is signed out of both", async () => {
    const [one, two] = [await replica(), await replica()];
    const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
    expect(await two.whoIs(bobs, LAST)).toBe(bob);
    expect(await one.whoIs(anns, LAST)).toBeNull();
    expect(await signedIn()).toEqual([]);
    expect(await two.whoIs(await signInAs(two, bob, LAST), LAST)).toBe(bob);
  });

  // Meant so, though nobody else is involved: one rule for every answer that comes to a browser with another nonce.
  test("one member who signed in with both is signed out too, and signs in once more", async () => {
    const api = await replica();
    const [before, now] = [await signInAs(api, ann, LAST), await signInAs(api, ann, FIRST)];
    expect(await api.whoIs(before, LAST)).toBe(ann);
    expect(await api.whoIs(now, LAST)).toBeNull();
    expect(await signedIn()).toEqual([]);
    expect(await api.whoIs(await signInAs(api, ann, LAST), LAST)).toBe(ann);
  });

  test("an answer that comes once the browser has signed out signs nobody in", async () => {
    const [one, two] = [await replica(), await replica()];
    const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
    expect(await two.whoIs(bobs, LAST)).toBe(bob);
    // As web signs out; the browser has neither cookie from here on.
    await two.signsOut(bobs, LAST);
    expect(await one.whoIs(anns, "none")).toBeNull();
    expect(await signedIn()).toEqual([]);
  });

  // A third page's answer came after Bob had signed in, so the browser's nonce says nothing about him.
  test("with a third nonce by then, the earlier one's answer replaces nobody", async () => {
    const [one, two] = [await replica(), await replica()];
    const third = `${"C".repeat(42)}Q`;
    const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
    expect(await two.whoIs(bobs, LAST)).toBe(bob);
    expect(await one.whoIs(anns, third)).toBeNull();
    expect(await signedIn()).toEqual([bob]);
    // A session in use is not asked again which browser it is in.
    for (const browser of [third, FIRST, "none", null]) expect(await two.whoIs(bobs, browser)).toBe(bob);
  });

  test("a session that names no browser, as an API from before made it, is over at its first use", async () => {
    const api = await replica();
    const anns = await signInAs(api, ann, FIRST);
    await sql(`UPDATE auth."session" SET browser = NULL`);
    expect(await api.whoIs(anns, FIRST)).toBeNull();
    expect(await signedIn()).toEqual([]);
  });

  // What is under way does not make the browser forget who it shows.
  test("an answer that comes while the account shown is reconnecting takes no place unasked", async () => {
    const [one, two] = [await replica(), await replica()];
    const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
    expect(await two.whoIs(bobs, LAST)).toBe(bob);
    const answer = await two.reconnect(bobs, LAST);
    expect(await one.whoIs(anns, LAST)).toBeNull();
    expect(await signedIn()).toEqual([]);
    expect(await two.finish(answer, bob, bobs, LAST)).toEqual({ refused: "expired" });
  });

  test("the same while the account shown signs in again for a permission, before and after its answer", async () => {
    const [one, two] = [await replica(), await replica()];
    for (const finished of [false, true]) {
      const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
      expect(await two.whoIs(bobs, LAST)).toBe(bob);
      const answer = await two.start(bob, bobs, LAST);
      if (finished) token(await two.finish(answer, bob, bobs, LAST));
      expect(await one.whoIs(anns, LAST)).toBeNull();
      expect(await signedIn()).toEqual([]);
      await sql("DELETE FROM auth.verification");
    }
  });

  test("a late start without the session changes nothing while the account shown reconnects", async () => {
    const [one, two] = [await replica(), await replica()];
    const bobs = await signInAs(one, bob, LAST);
    expect(await one.whoIs(bobs, LAST)).toBe(bob);
    const answer = await one.reconnect(bobs, LAST);
    expect(await two.asks(ann, undefined, LAST)).toBe("already_signed_in");
    expect(await one.finish(answer, bob, bobs, LAST)).toBe(bobs);
    expect(await two.whoIs(bobs, LAST)).toBe(bob);
  });

  test("a member who reconnects or adds a permission stays signed in", async () => {
    const [one, two] = [await replica(), await replica()];
    const before = await signInAs(one, bob, LAST);
    expect(await one.whoIs(before, LAST)).toBe(bob);
    expect(await two.finish(await one.reconnect(before, LAST), bob, before, LAST)).toBe(before);
    expect(await one.whoIs(before, LAST)).toBe(bob);
    const now = token(await two.finish(await one.start(bob, before, LAST), bob, before, LAST));
    expect(await one.whoIs(now, LAST)).toBe(bob);
    await one.endAs(before);
    // The one before is over; nothing holds the new one to it.
    expect(await two.finish(await one.reconnect(now, LAST), bob, now, LAST)).toBe(now);
    expect(await two.whoIs(now, LAST)).toBe(bob);
    expect(await signedIn()).toEqual([bob]);
  });

  // Web ends the one before as the answer leaves; here that failed.
  test("a member who signed in again and signs out has no session left, also when the one before was not ended", async () => {
    const api = await replica();
    const before = await signInAs(api, ann, LAST);
    expect(await api.whoIs(before, LAST)).toBe(ann);
    const now = token(await api.finish(await api.start(ann, before, LAST), ann, before, LAST));
    expect(await signedIn()).toEqual([ann, ann]);
    expect(await api.whoIs(now, LAST)).toBe(ann);
    expect(await signedIn()).toEqual([ann]);
    expect(await api.endAs(now)).toBe("ok");
    expect(await signedIn()).toEqual([]);
    expect(await api.works(ann)).toBe("auth_dead");
  });

  test("a session that ended as it was used for the first time ends no other", async () => {
    const api = await replica();
    const bobs = await signInAs(api, bob, LAST);
    expect(await api.whoIs(bobs, LAST)).toBe(bob);
    const row = await sql("SELECT value FROM auth.verification");
    expect(await api.arrives(crypto.randomUUID(), LAST)).toBe("over");
    expect(await sql("SELECT value FROM auth.verification")).toBe(row);
    expect(await api.whoIs(bobs, LAST)).toBe(bob);
  });

  test("both used at the same moment: never both accounts", async () => {
    const [one, two] = [await replica(), await replica()];
    for (let round = 0; round < 15; round += 1) {
      const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
      await Promise.all([one.whoIs(anns, LAST), Bun.sleep(round % 3).then(() => two.whoIs(bobs, LAST))]);
      expect((await signedIn()).length).toBeLessThan(2);
      await sql(`DELETE FROM auth."session"; DELETE FROM auth.verification`);
    }
  }, 60_000);

  /** An hour and a minute go by for all that is stored about sign-ins and sessions. */
  const anHourLater = () =>
    sql(`UPDATE auth.verification SET "expiresAt" = "expiresAt" - interval '61 minutes';
      UPDATE auth."session" SET "expiresAt" = "expiresAt" - interval '61 minutes',
        "createdAt" = "createdAt" - interval '61 minutes', "updatedAt" = "updatedAt" - interval '61 minutes'`);

  // Nothing is known any more then of what else the browser did since.
  test("an answer that lands after 61 minutes signs nobody in", async () => {
    const [one, two] = [await replica(), await replica()];
    const anns = await signInAs(one, ann, FIRST);
    await anHourLater();
    expect(await two.whoIs(anns, FIRST)).toBeNull();
    expect(await signedIn()).toEqual([]);
    expect(await two.whoIs(await signInAs(two, ann, FIRST), FIRST)).toBe(ann);
  });

  test.each([
    // The browser has the late answer's cookie in place of Bob's, so his session ends while it is known here.
    ["just now", false, []],
    ["over an hour ago", true, [bob]],
  ])("nor does it replace somebody who signed in since, with the same nonce, %s", async (_when, forgotten, left) => {
    const [one, two] = [await replica(), await replica()];
    const anns = await signInAs(one, ann, FIRST);
    await anHourLater();
    const bobs = await signInAs(two, bob, FIRST);
    expect(await two.whoIs(bobs, FIRST)).toBe(bob);
    if (forgotten) await anHourLater();
    expect(await one.whoIs(anns, FIRST)).toBeNull();
    expect(await signedIn()).toEqual(left);
  });

  test("a browser that signs out before its first page ends the session and its grant", async () => {
    const api = await replica();
    const anns = await signInAs(api, ann, FIRST);
    await api.signsOut(anns, FIRST);
    expect(await signedIn()).toEqual([]);
    expect(await api.works(ann)).toBe("auth_dead");
  });

  test("the hourly pass ends a session no browser used within its hour, and the grant with it", async () => {
    const api = await replica();
    await signInAs(api, ann, FIRST);
    const bobs = await signInAs(api, bob, LAST);
    expect(await api.whoIs(bobs, LAST)).toBe(bob);
    await api.sweep();
    expect(await signedIn()).toEqual([ann, bob].toSorted());
    await anHourLater();
    // Her grant was renewed a moment ago, as the pass over plugins or invitations does.
    await api.sweep();
    expect(await signedIn()).toEqual([bob]);
    expect([await api.works(ann), await api.works(bob)]).toEqual(["auth_dead", "ok"]);
  });

  test("a member with another browser signed in keeps the grant when that pass ends a session", async () => {
    const api = await replica();
    expect(await api.whoIs(await signInAs(api, ann, LAST), LAST)).toBe(ann);
    await signInAs(api, ann, FIRST);
    await anHourLater();
    await api.sweep();
    expect(await signedIn()).toEqual([ann]);
    expect(await api.works(ann)).toBe("ok");
  });

  test("a sign-in started again and again from a session no browser used does not keep that past its hour", async () => {
    const api = await replica();
    const anns = await signInAs(api, ann, FIRST);
    const minutesLater = (minutes: number) =>
      sql(`UPDATE auth.verification SET "expiresAt" = "expiresAt" - interval '${minutes} minutes';
        UPDATE auth."session" SET "createdAt" = "createdAt" - interval '${minutes} minutes'`);
    await minutesLater(40);
    expect(await api.asks(ann, anns, FIRST)).toBe("started");
    await minutesLater(40);
    expect(await api.whoIs(anns, FIRST)).toBeNull();
    expect(await signedIn()).toEqual([]);
  });

  test("a first use that waited for its turn until the hour was over comes too late", async () => {
    const api = await replica();
    const anns = await signInAs(api, ann, FIRST);
    const holder = await postgres.connectAs(database, "backend", 1);
    closing.push(() => holder.close());
    const waiting = `FROM pg_stat_activity WHERE datname = '${database}' AND wait_event = 'advisory'`;
    let use: Promise<string | null> | undefined;
    await holder.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${LockNamespace.signInAttempts}::int4, hashtext(${browserKey(FIRST)}))`;
      use = api.whoIs(anns, FIRST);
      for (const end = Date.now() + 5_000; (await sql(`SELECT count(*) ${waiting}`)) !== "1"; await Bun.sleep(5))
        if (Date.now() > end) throw new Error("it does not wait");
      // Its hour ends just after its transaction began, so before it has its turn.
      await sql(`UPDATE auth."session" SET "createdAt" =
        (SELECT xact_start ${waiting}) - interval '1 hour' + interval '1 millisecond'`);
    });
    expect(await use).toBeNull();
  });

  test("a session no browser has used yet is not kept longer by requests that are refused", async () => {
    const one = await replica();
    const anns = await signInAs(one, ann, FIRST);
    // Two days old, so past the day after which a use moves its end.
    await sql(`UPDATE auth."session" SET "expiresAt" = now() + interval '5 days'`);
    const end = () => sql(`SELECT "expiresAt" FROM auth."session"`);
    const before = await end();
    for (const browser of [null, "not a nonce"]) expect(await one.whoIs(anns, browser)).toBeNull();
    for (const close of closing.splice(0)) await close();
    const restarted = await replica();
    expect(await restarted.whoIs(anns, null)).toBeNull();
    expect(await end()).toBe(before);
    // Its own browser's first use is a use like any other.
    expect(await restarted.whoIs(anns, FIRST)).toBe(ann);
    expect(await sql(`SELECT "expiresAt" > now() + interval '6 days 23 hours' FROM auth."session"`)).toBe("t");
  });

  test.each([null, "not a nonce"])(
    "a first use that does not name the browser is nobody's and ends nothing: %s",
    async (none) => {
      const [one, two] = [await replica(), await replica()];
      const [anns, bobs] = [await signInAs(one, ann, FIRST), await signInAs(two, bob, LAST)];
      expect(await two.whoIs(bobs, LAST)).toBe(bob);
      expect(await one.whoIs(anns, none)).toBeNull();
      expect(await one.endAs(anns)).toBe("no_session");
      expect(await signedIn()).toEqual([ann, bob].toSorted());
      expect(await one.whoIs(anns, FIRST)).toBe(ann);
    },
  );
});

describe("what a start leaves alone", () => {
  test("the session the browser holds, until the member's new one is in", async () => {
    const api = await replica();
    const before = token(await api.finish(await api.start(ann), ann));
    const again = await api.start(ann, before);
    expect(await api.whoIs(before)).toBe(ann);
    expect(await api.whoIs(token(await api.finish(again, ann, before)))).toBe(ann);
  });

  test("an account the browser is signed in to: another one is refused", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start(ann), ann));
    const forBob = await api.start(bob, anns);
    expect(await api.finish(forBob, bob, anns)).toEqual({ refused: "other_account" });
    expect(await signedIn()).toEqual([ann]);
  });

  test("another browser's sign-in, and the session it made", async () => {
    const api = await replica();
    const forAnn = await api.start(ann, undefined, OTHER_BROWSER);
    const bobs = token(await api.finish(await api.start(bob), bob));
    const anns = token(await api.finish(forAnn, ann, undefined, OTHER_BROWSER));
    expect([await api.whoIs(bobs), await api.whoIs(anns, OTHER_BROWSER)]).toEqual([bob, ann]);
  });
});

describe("reconnecting", () => {
  /** Two browsers signed in as Ann. */
  async function connected(api: Awaited<ReturnType<typeof replica>>) {
    const laptop = token(await api.finish(await api.start(ann), ann));
    const phone = token(
      await api.finish(await api.start(ann, undefined, OTHER_BROWSER), ann, undefined, OTHER_BROWSER),
    );
    expect([await api.whoIs(laptop), await api.whoIs(phone, OTHER_BROWSER)]).toEqual([ann, ann]);
    return { laptop, phone };
  }
  /** The same, when her grant is gone. */
  async function disconnected(api: Awaited<ReturnType<typeof replica>>) {
    const browsers = await connected(api);
    await sql("DELETE FROM app.oauth_session");
    return browsers;
  }

  test("the hourly pass asks no server about a grant in use, however old, and leaves it", async () => {
    const api = await replica();
    await connected(api);
    await api.unusedForDays(ann);
    const asked: string[] = [];
    const { answer } = server;
    server.answer = (request) => {
      asked.push(request.url);
      return answer(request);
    };
    expect(await api.sweep()).toBe(0);
    expect(asked).toEqual([]);
    expect(await sql("SELECT count(*) FROM app.oauth_session")).toBe("1");
    expect(await api.works(ann)).toBe("ok");
  });

  test("a grant its server revoked ends at its next use, both browsers stay signed in, and one reconnects", async () => {
    const api = await replica();
    const { laptop, phone } = await connected(api);
    server.refused.add("2");
    server.refuseRefresh = true;
    expect(await api.works(ann)).toBe("auth_dead");
    expect(await sql("SELECT count(*) FROM app.oauth_session")).toBe("0");
    const browsers = async () => [await api.whoIs(laptop), await api.whoIs(phone, OTHER_BROWSER)];
    expect(await browsers()).toEqual([ann, ann]);
    server.refuseRefresh = false;
    expect(await api.finish(await api.reconnect(laptop), ann, laptop)).toBe(laptop);
    expect(await api.works(ann)).toBe("ok");
    expect(await browsers()).toEqual([ann, ann]);
  });

  test("a session ended by another browser while the reconnect finishes gets no new grant", async () => {
    let asked = () => Promise.resolve();
    const api = await replica(() => asked());
    const { laptop, phone } = await disconnected(api);
    const answer = await api.reconnect(laptop);
    asked = async () =>
      void (await sql(`DELETE FROM auth."session" WHERE token = '${laptop.slice(0, laptop.lastIndexOf("."))}'`));
    expect(await api.finish(answer, ann, laptop)).toEqual({ refused: "expired" });
    asked = () => Promise.resolve();
    expect(await api.whoIs(phone)).toBe(ann);
    expect(await sql("SELECT count(*) FROM app.oauth_session")).toBe("0");
    expect(await signedIn()).toEqual([ann]);
  });

  test("is ended by a sign-in started after it, like any other", async () => {
    const api = await replica();
    const { laptop } = await disconnected(api);
    const answer = await api.reconnect(laptop);
    await api.start(ann, laptop);
    expect(await api.finish(answer, ann, laptop)).toEqual({ refused: "replaced" });
    expect(await api.whoIs(laptop)).toBe(ann);
  });

  test("keeps the session, and the member's server works again", async () => {
    const api = await replica();
    const { laptop } = await disconnected(api);
    expect(await api.works(ann)).toBe("auth_dead");
    expect(await api.finish(await api.reconnect(laptop), ann, laptop)).toBe(laptop);
    expect(await api.works(ann)).toBe("ok");
  });
});
