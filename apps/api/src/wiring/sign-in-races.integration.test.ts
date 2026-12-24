// What a sign-in, a sign-out and a deletion do to each other when one of them stops part-way: each is held at one named
// step, never for a time. Real Better Auth, Postgres, stores, locks and OAuth library, on two API replicas; the
// authorization server and the PDS are stand-ins.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { did as ann, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import type { CompleteResult } from "../libs/auth/atproto-plugin.ts";
import { createAuthDatabase, createSessionSweep } from "../libs/auth/index.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createLogger } from "../shared/log/index.ts";
import { grantOver, memberGrants, sealer, sealerWith, sessionsOver, silent } from "./test-member-grants.ts";

/** Two browsers' nonces. */
const [BROWSER, OTHER_BROWSER] = [`${"A".repeat(42)}Q`, `${"B".repeat(42)}Q`];

let postgres: TestPostgres;
let database: string;
let server: ReturnType<typeof standInServer>;
const closing: (() => Promise<unknown>)[] = [];
const lines: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => lines.push(line),
});

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());
beforeEach(async () => {
  await postgres.empty(database);
  await signUp(sql, ann);
  server = standInServer();
  lines.length = 0;
});
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

const sql = (text: string) => postgres.sql(database, text);
const count = async (from: string) => Number(await sql(`SELECT count(*) FROM ${from}`));
/** The browser each session was made in, whose nonce web sends with it. */
const browsers = new Map<string, string>();
const bearer = (token: string) =>
  new Headers({ authorization: `Bearer ${token}`, "browser-nonce": browsers.get(token) ?? "none" });
const deadline = () => AbortSignal.timeout(10_000);
/** How long a grant waits for its end, in minutes. */
const WEEK_MIN = 7 * 24 * 60;
/** As if `minutes` had passed for the grants that wait for their end. */
const ageGrants = (minutes: number) =>
  sql(`UPDATE app.replaced_grant SET replaced_at = replaced_at - interval '${minutes} minutes'`);

/** One place where a process stops, until it is let on. */
function stop() {
  const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  return {
    reached: reached.promise,
    release: () => go.resolve(),
    async here() {
      reached.resolve();
      await go.promise;
    },
  };
}

/** One API process. `beforeStoring` runs right before it stores a grant, once its session is made and admitted. */
async function replica(beforeStoring: () => Promise<void> = () => Promise.resolve(), seal = sealer) {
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
  const watched = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => pool(strings, ...values), {
    // Any other statement goes as it is: Drizzle asks more of what `unsafe` gives than a promise has.
    unsafe(text: string, params: unknown[]) {
      const send = () => pool.unsafe(text, params);
      const stores = /^\s*(insert into|with.*update) "app"\."oauth_session"/is.test(text);
      return stores ? beforeStoring().then(send) : send();
    },
    begin: pool.begin.bind(pool),
    options: pool.options,
  }) as unknown as Pool;
  const grants = await memberGrants({ pool: watched, lockPool }, server, undefined, seal, undefined, log);
  const erased = createErasedMembers(pool, { pool: lockPool, log }, grants.signInLock.exclusive);
  const sessions = sessionsOver(grants, auth, (did) => erased.deleting(did));
  const grant = grantOver(grants, log);
  const answerTo = (started: Awaited<ReturnType<typeof sessions.start>>) => {
    if (!started.ok) throw new Error(`not started: ${started.reason}`);
    return String(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  };
  return {
    start: async (held?: string, browser = BROWSER) => answerTo(await sessions.start(ann, browser, held)),
    async reconnect(held: string) {
      const started = await sessions.reconnect(bearer(held), BROWSER);
      if (started === "no_session") throw new Error(started);
      return answerTo(started);
    },
    async finish(answer: string, held?: string, browser = BROWSER) {
      const finished = outcome(await sessions.complete(answer, browser, undefined, undefined, held));
      if (typeof finished === "string") browsers.set(finished, browser);
      return finished;
    },
    /** As web signs a browser out: first the sign-ins it has open, then its session. */
    async signOut(token: string, browser = BROWSER) {
      await sessions.endSignIns(browser, token);
      return sessions.signOut(bearer(token));
    },
    endOthers: (token: string) => sessions.endOthers(bearer(token)),
    whoIs: async (token: string) => (await sessions.current(bearer(token)))?.did ?? null,
    works: async () =>
      (await grants.pdsCall(null, ann, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true })).kind,
    /** The hourly pass over sessions and grants, for grants stored `2 hours` ago. */
    async sweep() {
      await sql("UPDATE app.oauth_session SET updated_at = now() - interval '2 hours'");
      return createSessionSweep(auth, grant, grants.liveGrants, log)();
    },
    /** The hourly cleanup of grants that only wait for their end, as if `minutes` had passed. */
    async cleanUp(minutes = 2) {
      await ageGrants(minutes);
      return grant.endReplaced(deadline());
    },
    /** What an account's deletion does with the grant. */
    endForDeletion: () => grant.end(ann, deadline()),
    /** The member's deletion, from its start to the end of their user. */
    async deleteAccount() {
      await erased.begin(ann);
      await sql(`DELETE FROM auth."user" WHERE id IN (SELECT "userId" FROM auth.account WHERE "accountId" = '${ann}')`);
      await sql("DELETE FROM app.oauth_session");
      await sql("DELETE FROM app.erasure_pending");
    },
    beginDeletion: () => erased.begin(ann),
  };
}
const outcome = (result: CompleteResult) => (result.ok ? result.sessionToken : { refused: result.reason });
const token = (answer: ReturnType<typeof outcome>): string => {
  if (typeof answer !== "string") throw new Error(answer.refused);
  return answer;
};
const accounts = () => count(`auth.account WHERE "accountId" = '${ann}'`);
const sessionsLeft = () => count('auth."session"');
const [stored, waiting] = [() => count("app.oauth_session"), () => count("app.replaced_grant")];
/** The sign-ins at the server, by number, whose grant it was told to end. */
const revoked = () => server.revoked.map((each) => each.split("-")[1]);

describe("a session left over by a process that stopped before it stored the grant", () => {
  /** Signs in on a process that stops there; its browser got no answer. */
  async function leftOver() {
    const reached = Promise.withResolvers<void>();
    const dead = await replica(() => {
      reached.resolve();
      return new Promise(() => {});
    });
    void dead.finish(await dead.start(undefined, OTHER_BROWSER), undefined, OTHER_BROWSER).catch(() => undefined);
    await reached.promise;
    await sql(END_LEASES);
  }

  test("holds the grant past the member's last sign-out, until it ends by itself; then the hourly pass ends both", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start()));
    await leftOver();
    expect([await sessionsLeft(), await stored()]).toEqual([2, 1]);
    expect(await api.signOut(anns)).toBe("ok");
    // It counts as a browser still signed in, for as long as a session lives without use.
    const lives = await sql(`SELECT "expiresAt" BETWEEN now() + interval '6 days 23 hours' AND now() + interval '7 days'
      FROM auth."session"`);
    expect([lives, await stored(), revoked()]).toEqual(["t", 1, []]);
    await api.sweep();
    expect([await sessionsLeft(), await stored(), revoked()]).toEqual([1, 1, []]);
    await sql(`UPDATE auth."session" SET "expiresAt" = now()`);
    await api.sweep();
    expect([await sessionsLeft(), await stored(), revoked()]).toEqual([0, 0, ["1"]]);
  });

  test("gone by then, leaves the last sign-out to end the grant", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start()));
    await leftOver();
    await sql(`UPDATE auth."session" SET "expiresAt" = now() WHERE NOT arrived AND token <> '${anns.split(".")[0]}'`);
    expect(await api.signOut(anns)).toBe("ok");
    expect([await stored(), revoked()]).toEqual([0, ["1"]]);
    await api.sweep();
    expect(await sessionsLeft()).toBe(0);
  });
});

describe("a grant its server did not end at the last sign-out", () => {
  test("is kept, only to be ended, until the server says that it did", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start()));
    server.refuseRevoke = true;
    expect(await api.signOut(anns)).toBe("ok");
    expect([await sessionsLeft(), await stored(), await waiting()]).toEqual([0, 0, 1]);
    // Nothing is done for the member with it any more.
    expect(await api.works()).toBe("auth_dead");
    expect([await api.cleanUp(), await waiting()]).toEqual([0, 1]);
    server.refuseRevoke = false;
    expect([await api.cleanUp(), await waiting(), revoked()]).toEqual([1, 0, ["1"]]);
  });

  test("is asked for until a week is over, and from then on only deleted, however late the pass comes", async () => {
    const api = await replica();
    const asked = () => server.askedToRevoke.length;
    for (const late of [0, 3 * 24 * 60]) {
      server.refuseRevoke = true;
      await api.signOut(token(await api.finish(await api.start())));
      // A minute before the week is over, then at its end or days after.
      await api.cleanUp(WEEK_MIN - 1);
      expect(await waiting()).toBe(1);
      const before = asked();
      server.refuseRevoke = false;
      expect(await api.cleanUp(1 + late)).toBe(1);
      expect([await waiting(), asked() - before]).toEqual([0, 0]);
    }
  });

  test("is no longer asked for after a week by the member's next sign-in or their deletion either", async () => {
    const api = await replica();
    server.refuseRevoke = true;
    await api.signOut(token(await api.finish(await api.start())));
    await ageGrants(WEEK_MIN);
    const before = server.askedToRevoke.length;
    token(await api.finish(await api.start()));
    expect(server.askedToRevoke.length).toBe(before);
    await api.endForDeletion();
    // One more, for the grant in use.
    expect([server.askedToRevoke.length - before > 0, await waiting(), await stored()]).toEqual([true, 0, 0]);
    expect(new Set(server.askedToRevoke.slice(before).map((each) => each.split("-")[1]))).toEqual(new Set(["2"]));
  });

  test("does not keep others from their turn: with 51 the oldest fifty of which never end, the last ends in the second pass", async () => {
    const api = await replica();
    server.refuseRevoke = true;
    await api.signOut(token(await api.finish(await api.start())));
    const [last] = (await sql("SELECT id FROM app.replaced_grant")).split("\n");
    // The fifty are older and do not open, which fails as a dead server does.
    await sql(`INSERT INTO app.replaced_grant (id, did, jwe, server, replaced_at)
      SELECT gen_random_uuid(), did, jwe, server, replaced_at - interval '1 hour' FROM app.replaced_grant, generate_series(1, 50)`);
    server.refuseRevoke = false;
    expect(await api.cleanUp()).toBe(0);
    expect([await api.cleanUp(), await count(`app.replaced_grant WHERE id = '${last}'`), revoked()]).toEqual([
      1,
      0,
      ["1"],
    ]);
  });

  test.each([
    [
      "one server with many accounts",
      "'did:plc:' || translate(lpad(i::text, 24, '0'), '0189', 'abcd')",
      "'https://b.example'",
    ],
    ["one account at the same server", "'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'", "server"],
  ])(
    "does not keep others from their turn: 200 older ones of %s, and the only one of another ends in the first pass",
    async (_whose, did, at) => {
      const api = await replica();
      server.refuseRevoke = true;
      await api.signOut(token(await api.finish(await api.start())));
      await sql(`INSERT INTO app.replaced_grant (id, did, jwe, server, replaced_at)
      SELECT gen_random_uuid(), ${did}, jwe, ${at}, replaced_at - interval '1 hour' FROM app.replaced_grant, generate_series(1, 200) i`);
      server.refuseRevoke = false;
      expect([await api.cleanUp(), revoked()]).toEqual([1, ["1"]]);
      // The rest of the pass is not left unused.
      expect(await count("app.replaced_grant WHERE tried_at IS NOT NULL")).toBe(49);
    },
  );

  test("waits with four others at most: the oldest is forgotten when a sixth comes, and the log counts it", async () => {
    const api = await replica();
    server.refuseRevoke = true;
    const forgotten = () =>
      lines
        .map((line) => JSON.parse(line) as { event: string; count?: number })
        .filter(({ event }) => event === "oauth.grants_given_up")
        .map(({ count: many }) => many);
    for (let each = 0; each < 5; each += 1) await api.signOut(token(await api.finish(await api.start())));
    expect([await waiting(), forgotten()]).toEqual([5, []]);
    const [oldest] = (await sql("SELECT id FROM app.replaced_grant ORDER BY replaced_at LIMIT 1")).split("\n");
    // By a sign-out, and by a sign-in over the one in use.
    token(await api.finish(await api.start()));
    token(await api.finish(await api.start()));
    expect([await waiting(), forgotten(), await count(`app.replaced_grant WHERE id = '${oldest}'`)]).toEqual([
      5,
      [1],
      0,
    ]);
    server.refuseRevoke = false;
    expect([await api.cleanUp(), revoked().toSorted(), await api.works()]).toEqual([
      5,
      ["2", "3", "4", "5", "6"],
      "ok",
    ]);
  });

  test("goes with the account when that is deleted, also while the server is away", async () => {
    const api = await replica();
    server.refuseRevoke = true;
    await api.signOut(token(await api.finish(await api.start())));
    token(await api.finish(await api.start()));
    await api.endForDeletion();
    expect([await stored(), await waiting()]).toEqual([0, 0]);
  });

  test("does not end the one a later sign-in brings", async () => {
    const api = await replica();
    server.refuseRevoke = true;
    await api.signOut(token(await api.finish(await api.start())));
    token(await api.finish(await api.start()));
    server.refuseRevoke = false;
    expect([await api.cleanUp(), revoked(), await api.works()]).toEqual([1, ["1"], "ok"]);
  });
});

describe("a grant that does not open in this process", () => {
  const events = () => lines.map((line) => JSON.parse(line) as { event: string; level: string; reason?: string });
  const setAside = () =>
    events()
      .filter(({ event, level }) => event === "oauth.grant_set_aside" && level === "error")
      .map(({ reason }) => reason);
  const unopened = () => events().filter(({ event }) => event === "oauth.grants_unopened").length;
  // A key it lacks, and another key under the same name.
  const closedTo = [
    ["key_missing", sealerWith("k2", 8)],
    ["unreadable", sealerWith("k1", 8)],
  ] as const;

  test.each(closedTo)("(%s) is set aside at sign-out, reported, and ended once it opens", async (why, seal) => {
    const [api, keyless] = [await replica(), await replica(undefined, seal)];
    const anns = token(await api.finish(await api.start()));
    expect(await keyless.signOut(anns)).toBe("ok");
    expect([await sessionsLeft(), await stored(), await waiting(), setAside()]).toEqual([0, 0, 1, [why]]);
    expect([await keyless.cleanUp(), await waiting(), unopened(), setAside(), revoked()]).toEqual([0, 1, 1, [why], []]);
    expect([await api.cleanUp(), await waiting(), revoked(), unopened()]).toEqual([1, 0, ["1"], 1]);
  });

  test.each(closedTo)("(%s) is set aside by the hourly pass over grants nobody uses", async (why, seal) => {
    const [api, keyless] = [await replica(), await replica(undefined, seal)];
    token(await api.finish(await api.start()));
    await sql('DELETE FROM auth."session"');
    await keyless.sweep();
    expect([await stored(), await waiting(), setAside(), revoked()]).toEqual([0, 1, [why], []]);
  });

  test.each(closedTo)(
    "(%s) keeps no one from signing in: the new grant works, the other browser stays",
    async (why, seal) => {
      const [api, keyless] = [await replica(), await replica(undefined, seal)];
      const phone = token(await api.finish(await api.start(undefined, OTHER_BROWSER), undefined, OTHER_BROWSER));
      const laptop = token(await keyless.finish(await keyless.start()));
      expect([await keyless.works(), await stored(), await waiting(), setAside()]).toEqual(["ok", 1, 1, [why]]);
      expect([await keyless.whoIs(phone), await keyless.whoIs(laptop)]).toEqual([ann, ann]);
      expect(revoked()).toEqual([]);
      // Its key is back: it is ended, and the new one goes on.
      expect([await api.cleanUp(), await waiting(), revoked(), await keyless.works()]).toEqual([1, 0, ["1"], "ok"]);
    },
  );

  test("goes after a week like any other, never opened", async () => {
    const [api, keyless] = [await replica(), await replica(undefined, sealerWith("k2", 8))];
    await keyless.signOut(token(await api.finish(await api.start())));
    expect([await keyless.cleanUp(WEEK_MIN), await waiting(), revoked()]).toEqual([1, 0, []]);
  });

  test("goes with the account when that is deleted", async () => {
    const [api, keyless] = [await replica(), await replica(undefined, sealerWith("k2", 8))];
    token(await api.finish(await api.start()));
    await keyless.endForDeletion();
    expect([await stored(), await waiting()]).toEqual([0, 0]);
  });

  test("is not set aside by a sign-in that may not store its own", async () => {
    const at = stop();
    const [api, keyless] = [await replica(), await replica(() => at.here(), sealerWith("k2", 8))];
    token(await api.finish(await api.start(undefined, OTHER_BROWSER), undefined, OTHER_BROWSER));
    const late = keyless.finish(await keyless.start());
    await at.reached;
    await api.start();
    at.release();
    expect(await late).toEqual({ refused: "replaced" });
    expect([await api.works(), await waiting(), setAside()]).toEqual(["ok", 0, []]);
  });
});

describe("a sign-in that stops right before it stores its grant", () => {
  test("stores none once the browser has started another: the member's other browser goes on with the old one", async () => {
    const at = stop();
    const [slow, api] = [await replica(() => at.here()), await replica()];
    const phone = token(await api.finish(await api.start(undefined, OTHER_BROWSER), undefined, OTHER_BROWSER));
    const late = slow.finish(await slow.start());
    await at.reached;
    await api.start();
    at.release();
    expect(await late).toEqual({ refused: "replaced" });
    expect([await api.whoIs(phone), await sessionsLeft(), await api.works()]).toEqual([ann, 1, "ok"]);
    // The one it had brought is ended, and nothing waits.
    expect([revoked(), await waiting()]).toEqual([["2"], 0]);
  });

  test("stores none once its browser signed out", async () => {
    const at = stop();
    const [slow, api] = [await replica(() => at.here()), await replica()];
    const anns = token(await api.finish(await api.start()));
    const late = slow.finish(await slow.start(anns), anns);
    await at.reached;
    // The sign-out waits for nothing the sign-in holds but the end of the grant, which comes after the session's.
    const out = api.signOut(anns);
    while ((await sessionsLeft()) > 0) await Bun.sleep(5);
    at.release();
    expect(await late).toEqual({ refused: "replaced" });
    expect(await out).toBe("ok");
    expect([await sessionsLeft(), await stored(), await waiting()]).toEqual([0, 0, 0]);
    expect(revoked().toSorted()).toEqual(["1", "2"]);
  });

  test("stores none once another browser of the member ended its session", async () => {
    const at = stop();
    const [slow, api] = [await replica(() => at.here()), await replica()];
    const phone = token(await api.finish(await api.start(undefined, OTHER_BROWSER), undefined, OTHER_BROWSER));
    const late = slow.finish(await slow.start());
    await at.reached;
    await api.endOthers(phone);
    at.release();
    expect(await late).toEqual({ refused: "failed" });
    expect([await sessionsLeft(), await api.whoIs(phone), await api.works()]).toEqual([1, ann, "ok"]);
  });

  test("stores none for a reconnect once the browser has started another, which keeps the session", async () => {
    const at = stop();
    const [slow, api] = [await replica(() => at.here()), await replica()];
    const anns = token(await api.finish(await api.start()));
    const late = slow.finish(await slow.reconnect(anns), anns);
    await at.reached;
    await api.start(anns);
    at.release();
    expect(await late).toEqual({ refused: "replaced" });
    expect([await api.whoIs(anns), await api.works(), revoked()]).toEqual([ann, "ok", ["2"]]);
  });

  test("stores none once a deletion was asked for", async () => {
    const at = stop();
    const [slow, api] = [await replica(() => at.here()), await replica()];
    const late = slow.finish(await slow.start());
    await at.reached;
    await api.beginDeletion();
    at.release();
    expect(await late).toEqual({ refused: "failed" });
    expect([await sessionsLeft(), await stored(), revoked()]).toEqual([0, 0, ["1"]]);
  });
});

describe("a browser that signs out while a sign-in of its own is at the server", () => {
  /** Stops the next sign-in once the server has given it a grant. */
  const atServer = () => {
    const at = stop();
    server.granted = () => {
      server.granted = async () => {};
      return at.here();
    };
    return at;
  };

  test("stays signed out, also when its session was over already", async () => {
    const [one, two] = [await replica(), await replica()];
    const anns = token(await one.finish(await one.start()));
    for (const outcome of ["ok", "no_session"] as const) {
      const answer = await one.start(outcome === "ok" ? anns : undefined);
      const at = atServer();
      const late = one.finish(answer, anns);
      await at.reached;
      expect(await two.signOut(anns)).toBe(outcome);
      at.release();
      expect(await late).toEqual({ refused: "replaced" });
      expect([await sessionsLeft(), await stored()]).toEqual([0, 0]);
    }
  });

  test("signing in again also needs the session it was asked from, ended by another browser or not", async () => {
    const api = await replica();
    const phone = token(await api.finish(await api.start(undefined, OTHER_BROWSER), undefined, OTHER_BROWSER));
    const laptop = token(await api.finish(await api.start()));
    const answer = await api.start(laptop);
    const at = atServer();
    const late = api.finish(answer, laptop);
    await at.reached;
    expect(await api.endOthers(phone)).not.toBe("no_session");
    at.release();
    expect(await late).toEqual({ refused: "expired" });
    expect([await sessionsLeft(), await api.whoIs(phone), await api.works()]).toEqual([1, ann, "ok"]);
  });

  test("a sign-in started from a session that is over does not start", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start()));
    await api.signOut(anns);
    await expect(api.start(anns)).rejects.toThrow("not started");
  });

  test("another browser's sign-in goes on", async () => {
    const api = await replica();
    const anns = token(await api.finish(await api.start()));
    const answer = await api.start(undefined, OTHER_BROWSER);
    await api.signOut(anns);
    expect(await api.whoIs(token(await api.finish(answer, undefined, OTHER_BROWSER)))).toBe(ann);
  });

  test("the next sign-in in this browser works", async () => {
    const api = await replica();
    await api.signOut(token(await api.finish(await api.start())));
    expect(await api.whoIs(token(await api.finish(await api.start())))).toBe(ann);
  });
});

describe("a sign-in and the deletion of its account", () => {
  test("one started before the deletion was asked for makes no account after it", async () => {
    const api = await replica();
    const answer = await api.start();
    await api.deleteAccount();
    expect(await api.finish(answer)).toEqual({ refused: "expired" });
    expect([await accounts(), await sessionsLeft(), await stored()]).toEqual([0, 0, 0]);
    expect(revoked()).toEqual(["1"]);
  });

  test("one started after it was asked for makes a new account", async () => {
    const api = await replica();
    await api.deleteAccount();
    expect(await api.whoIs(token(await api.finish(await api.start())))).toBe(ann);
    expect(await accounts()).toBe(1);
  });

  test("when it was asked for is kept under no name and for an hour", async () => {
    const api = await replica();
    await api.deleteAccount();
    const kept = await sql(`SELECT identifier, "expiresAt" <= now() + interval '1 hour' FROM auth.verification`);
    expect(kept).toMatch(/^deletion-asked:[0-9a-f]{64}\|t$/);
  });
});
