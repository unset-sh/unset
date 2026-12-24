// Two API replicas over one real Postgres, each with the wiring that ships, when one fails to use a member's old
// credentials while the member signs in again on the other. The failed replica is stopped right before a delete it is
// about to send, the new sign-in finishes, and the delete goes on. Only the authorization server, the PDS and the PLC
// directory are stand-ins; the OAuth library, the stores, the locks and the browser sessions are real.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Identity } from "../libs/atproto/identity.ts";
import type { SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { SpaceRulesError } from "../libs/atproto/pds/pds-errors.ts";
import { did, identity, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import type { PdsOperation } from "../libs/atproto/pds/repo-record.ts";
import { context } from "../libs/atproto/pds/space-client.ts";
import { readAs } from "../libs/atproto/pds/view-reads.ts";
import { createGroupGrantStores } from "../libs/postgres/group-grants.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { inReadTime } from "../shared/change-time.ts";
import { asOneView, viewMemo } from "../shared/one-view.ts";
import { grantOver, memberGrants, sealer, signInOver, silent } from "./test-member-grants.ts";
import { until } from "./test-process.ts";

const PAST = "2026-01-01T00:00:00.000Z";
const FOUNDER = "did:plc:ffffffffffffffffffffffff";

let postgres: TestPostgres;
let database: string;
let server: ReturnType<typeof standInServer>;
const open: Pool[] = [];

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
});
afterAll(() => postgres.stop());
beforeEach(async () => {
  await postgres.empty(database);
  await signUp(sql, did);
  server = standInServer();
});
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
});

const sql = (text: string) => postgres.sql(database, text);
/** The browsers signed in as the member, oldest first. */
const browsers = async () =>
  (await sql(`SELECT token FROM auth."session" WHERE did = '${did}' ORDER BY "createdAt"`)).split("\n").filter(Boolean);

/** The statement a sign-in stores its credentials with: over the old ones, or where none are. */
const STORES_A_SIGN_IN = /^\s*(insert into|with "changed" as \(update) "app"\."oauth_session"/i;

/** Stops a replica right before the `nth` DELETE, or other `statement`, it sends: `reached`, then `resume`, then `sent`. */
function pauseAt(nth: number, statement = /^\s*delete/i) {
  const [reached, resumed, sent] = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ];
  let seen = 0;
  const wrap = (pool: Pool): Pool => {
    // The stores send Drizzle's compiled text through `unsafe` (packages/db `compile`).
    const unsafe = (text: string, params: unknown[]) => {
      if (!statement.test(text) || (seen += 1) !== nth) return pool.unsafe(text, params);
      reached.resolve();
      return resumed.promise.then(() => pool.unsafe(text, params)).finally(sent.resolve);
    };
    return Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => pool(strings, ...values), {
      unsafe,
      options: pool.options,
    }) as unknown as Pool;
  };
  return { wrap, reached: reached.promise, resume: resumed.resolve, sent: sent.promise };
}

/** What the next query or lock of a replica fails with, once, as a driver's own bug would. */
type Broken = {
  store?: Error;
  lock?: Error;
  /** While set, each write of credentials fails: before it reaches Postgres, or after, with its answer lost. */
  writes?: "before" | "after" | undefined;
  /** How often the replica asked for a turn of a lock. */
  turns?: number;
};

function breakable(pool: Pool, broken: Broken, part: "store" | "lock"): Pool {
  const unlessBroken = <T>(send: () => T): T | Promise<never> => {
    const error = broken[part];
    delete broken[part];
    return error === undefined ? send() : Promise.reject(error);
  };
  const tagged = (strings: TemplateStringsArray, ...values: unknown[]) => unlessBroken(() => pool(strings, ...values));
  return Object.assign(tagged, {
    unsafe: (text: string, params: unknown[]) => {
      if (part === "lock" && /insert into app\.work_lease/i.test(text)) broken.turns = (broken.turns ?? 0) + 1;
      if (part === "lock" || broken.writes === undefined || !/^\s*(insert|update)/i.test(text))
        return unlessBroken(() => pool.unsafe(text, params));
      const lost = () => Promise.reject(new Error("connection closed"));
      return broken.writes === "before" ? lost() : Promise.resolve(pool.unsafe(text, params)).then(lost);
    },
    begin: (work: Parameters<Pool["begin"]>[1]) => unlessBroken(() => pool.begin(work as never)),
    options: pool.options,
  }) as unknown as Pool;
}

async function replica(
  pause?: ReturnType<typeof pauseAt>,
  broken: Broken = {},
  around: Pick<Identity, "oauth" | "knownPds"> = identity,
) {
  const [pool, lockPool] = [
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
  ];
  open.push(pool, lockPool);
  const grants = await memberGrants(
    {
      pool: breakable(pause === undefined ? pool : pause.wrap(pool), broken, "store"),
      lockPool: breakable(lockPool, broken, "lock"),
    },
    server,
    around,
  );
  return {
    ...grants,
    groupGrants: createGroupGrantStores<SavedSession>({ pool: breakable(pool, broken, "store"), sealer, log: silent }),
    /** A whole sign-in, from the PDS's page to the browser's session row, as the sign-in route runs one. */
    async signIn(browser: string) {
      await signInOver(
        grants,
        did,
        async () => new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }),
        (session) =>
          sql(`INSERT INTO auth."session" (id, "expiresAt", token, "updatedAt", "userId", did)
            SELECT '${session}', now() + interval '7 days', '${browser}', now(), id, '${did}' FROM auth."user"`),
        () => sql(`DELETE FROM auth."session" WHERE token = '${browser}'`),
      );
    },
    callPds: () => grants.pdsCall(null, did, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true }),
  };
}
type Replica = Awaited<ReturnType<typeof replica>>;

/** Rewrites what is stored for the member, as an older version or a changed key ring would have left it. */
async function restored(on: Replica, change: (saved: SavedSession) => unknown) {
  const saved = await on.sessionStore.get(did);
  if (saved === undefined) throw new Error("no credentials are stored");
  await on.sessionStore.set(did, change(saved) as SavedSession);
}
const expire = (on: Replica) =>
  restored(on, (saved) => ({ ...saved, tokenSet: { ...saved.tokenSet, expires_at: PAST } }));

/** Every browser of the member is signed out, as a sign-out and an erasure do before they end the credentials. */
const signedOut = async () => {
  await sql(`DELETE FROM auth."session" WHERE did = '${did}'`);
  return 0;
};

/** How the first sign-in's credentials fail, and which of the failing replica's deletes come after its lock is gone. */
const failures: { name: string; deletes: number[]; spoil: (on: Replica) => Promise<void> }[] = [
  {
    name: "cannot be read by the library",
    deletes: [1, 2],
    spoil: (on) =>
      restored(on, ({ tokenSet: _gone, ...saved }) => ({ ...saved, authMethod: { method: "private_key_jwt" } })),
  },
  {
    name: "are bound to a client key we no longer hold",
    deletes: [1, 2],
    spoil: (on) => restored(on, (saved) => ({ ...saved, authMethod: { method: "private_key_jwt", kid: "retired" } })),
  },
  {
    name: "cannot be refreshed",
    deletes: [2],
    spoil: async (on) => {
      server.refuseRefresh = true;
      await expire(on);
    },
  },
  {
    name: "are refused by the PDS even after a refresh",
    deletes: [1, 2],
    spoil: async () => void server.refused.add("1"),
  },
];

for (const { name, deletes, spoil } of failures) {
  describe(`credentials that ${name}`, () => {
    test("are deleted when nobody signs in again, and the browser stays signed in", async () => {
      const a = await replica();
      await a.signIn("old");
      await spoil(a);
      expect(await a.callPds()).toEqual({ kind: "auth_dead" });
      expect(await a.sessionStore.get(did)).toBeUndefined();
      expect(await browsers()).toEqual(["old"]);
      // Nothing more is asked of the PDS for them.
      const calls = server.revoked.length;
      expect(await a.callPds()).toEqual({ kind: "auth_dead" });
      expect(server.revoked).toHaveLength(calls);
    });

    for (const nth of deletes) {
      test(`leave a sign-in on another replica alone, before delete ${nth}`, async () => {
        const pause = pauseAt(nth);
        const [a, b] = [await replica(pause), await replica()];
        await b.signIn("old");
        await spoil(b);
        const failing = a.callPds();
        await Promise.race([pause.reached, failing]);
        server.refuseRefresh = false;
        await b.signIn("new");
        pause.resume();
        await failing;
        expect((await b.sessionStore.get(did))?.tokenSet.access_token).toBe("at-2-0");
        expect(await browsers()).toContain("new");
        expect((await b.callPds()).kind).toBe("ok");
        expect((await a.callPds()).kind).toBe("ok");
      });
    }
  });
}

test("a member who signed in again meanwhile is not told their session ended", async () => {
  const pause = pauseAt(1);
  const [a, b] = [await replica(pause), await replica()];
  await b.signIn("old");
  await failures[0]?.spoil(b);
  const failing = a.callPds();
  await pause.reached;
  await b.signIn("new");
  pause.resume();
  expect(await failing).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
  expect(await browsers()).toEqual(["old", "new"]);
});

/** One call of two requests, with `between` them, as a page's save or a background job makes. */
const callAround = (on: Replica, between: () => Promise<unknown>) =>
  on.pdsCall(
    null,
    did,
    async (xrpc) => {
      await xrpc.com.atproto.server.getSession();
      await between();
      return (await xrpc.com.atproto.server.getSession()).data.did;
    },
    { idempotent: false },
  );

// A session signs with the key it was restored with, and the credentials stored for the member are read anew for each
// request. After a second sign-in they belong to another key, and must neither be used nor deleted by the older session.
for (const where of ["the same process", "another process"] as const) {
  describe(`a call that began before the member signed in on a second browser, in ${where}`, () => {
    const pair = async () => {
      const a = await replica();
      await a.signIn("first");
      return { a, b: where === "the same process" ? a : await replica() };
    };
    const access = async (on: Replica) => (await on.sessionStore.get(did))?.tokenSet.access_token;
    test("goes on with the new credentials, and both browsers stay signed in", async () => {
      const { a, b } = await pair();
      expect(await callAround(a, () => b.signIn("second"))).toEqual({ kind: "ok", value: did });
      expect(await access(b)).toBe("at-2-0");
      expect(await browsers()).toEqual(["first", "second"]);
      expect((await b.callPds()).kind).toBe("ok");
    });

    test("renews the new credentials when they have expired, for their own key", async () => {
      const { a, b } = await pair();
      const signInThenWait = async () => {
        await b.signIn("second");
        await expire(b);
      };
      expect(await callAround(a, signInThenWait)).toEqual({ kind: "ok", value: did });
      expect(await access(b)).toBe("at-2-1");
      expect(await browsers()).toEqual(["first", "second"]);
    });

    test("asks to try again when its request was on its way, and both browsers stay signed in", async () => {
      const { a, b } = await pair();
      const [arrived, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      server.called = async () => {
        server.called = async () => {};
        arrived.resolve();
        await goOn.promise;
      };
      const calling = a.callPds();
      await arrived.promise;
      await b.signIn("second");
      goOn.resolve();
      expect(await calling).toEqual({ kind: "transient", code: "pds_unavailable" });
      expect(await access(b)).toBe("at-2-0");
      expect(await browsers()).toEqual(["first", "second"]);
      expect((await a.callPds()).kind).toBe("ok");
    });

    test("ends the new credentials when they are dead too, and both browsers stay signed in", async () => {
      const { a, b } = await pair();
      const signInThenRevoke = async () => {
        await b.signIn("second");
        server.refused.add("2");
        server.refuseRefresh = true;
      };
      expect(await callAround(a, signInThenRevoke)).toEqual({ kind: "auth_dead" });
      expect(await access(b)).toBeUndefined();
      expect(await browsers()).toEqual(["first", "second"]);
    });

    test("gets no further once the member has signed out everywhere", async () => {
      const { a, b } = await pair();
      const signInThenOut = async () => {
        await b.signIn("second");
        await grantOf(b).endIfLast(did, signedOut, AbortSignal.timeout(5_000));
      };
      expect((await callAround(a, signInThenOut)).kind).not.toBe("ok");
      expect(await browsers()).toEqual([]);
      expect(await a.callPds()).toEqual({ kind: "auth_dead" });
    });
  });
}

// The reads of one view go on with the credentials the first of them took a turn of the lock for, as long as those are
// the ones stored.
describe("a view of a page", () => {
  /** One read of the member's server. */
  const read = (on: Replica) =>
    readAs(on.pdsCall, did, async (xrpc) => (await xrpc.com.atproto.server.getSession()).data.did);
  /** Two reads side by side, `between`, and two more. */
  const viewAround = (on: Replica, between: () => Promise<unknown>) =>
    asOneView(async () => {
      const before = await Promise.all([read(on), read(on)]);
      await between();
      return { before, after: await Promise.all([read(on), read(on)]) };
    });
  const fine = { kind: "ok", value: did } as const;
  /** The access token of each such read that reached the member's server from now on. */
  const sentFrom = () => {
    const [sent, { answer }] = [[] as string[], server];
    server.answer = (request) => {
      if (request.url.endsWith("/xrpc/com.atproto.server.getSession"))
        sent.push(request.headers.get("authorization")?.replace("DPoP ", "") ?? "none");
      return answer(request);
    };
    return sent;
  };

  test("takes one turn of the lock for all its reads", async () => {
    const counted: Broken = {};
    const on = await replica(undefined, counted);
    await on.signIn("first");
    counted.turns = 0;
    expect(await viewAround(on, async () => {})).toEqual({ before: [fine, fine], after: [fine, fine] });
    expect(counted.turns).toBe(1);
    // The next view keeps nothing of it.
    await viewAround(on, async () => {});
    expect(counted.turns).toBe(2);
  });

  test("without a pause between them, holds up no change of the member's on another replica", async () => {
    const [a, b] = [await replica(), await replica()];
    await a.signIn("first");
    let [views, over] = [0, false];
    const viewing = Array.from({ length: 3 }, async () => {
      while (!over) {
        await viewAround(a, async () => {});
        views += 1;
      }
    });
    try {
      for (let nth = 0; nth < 5; nth += 1) {
        const [began, before] = [performance.now(), views];
        await until(async () => views > before);
        // As a removal works: a turn for the call, and one for each of its requests.
        expect((await callAround(b, async () => {})).kind).toBe("ok");
        expect(performance.now() - began).toBeLessThan(5_000);
      }
    } finally {
      over = true;
      await Promise.all(viewing);
    }
  }, 30_000);

  test("takes a turn for each request that writes", async () => {
    const counted: Broken = {};
    const on = await replica(undefined, counted);
    await on.signIn("first");
    counted.turns = 0;
    await asOneView(async () => {
      await read(on);
      const ctx = { ...context(), memo: viewMemo() ?? new Map() };
      await on.pdsCall(ctx, did, (xrpc) => xrpc.com.atproto.server.requestEmailUpdate(), {
        idempotent: true,
      });
    });
    expect(counted.turns).toBe(2);
  });

  test.each(["the same process", "another process"])(
    "sends nothing more once the member signed out everywhere, in %s",
    async (where) => {
      const a = await replica();
      const b = where === "the same process" ? a : await replica();
      await a.signIn("first");
      const sent = sentFrom();
      const out = () => grantOf(b).endIfLast(did, signedOut, AbortSignal.timeout(5_000));
      const { before, after } = await viewAround(a, out);
      expect(before).toEqual([fine, fine]);
      expect(after.map(({ kind }) => kind)).not.toContain("ok");
      expect(sent).toEqual(["at-1-0", "at-1-0"]);
    },
  );

  test("goes on with the credentials of a sign-in on a second browser", async () => {
    const [a, b] = [await replica(), await replica()];
    await a.signIn("first");
    const sent = sentFrom();
    expect((await viewAround(a, () => b.signIn("second"))).after).toEqual([fine, fine]);
    expect(sent).toEqual(["at-1-0", "at-1-0", "at-2-0", "at-2-0"]);
    expect(await browsers()).toEqual(["first", "second"]);
  });

  test("goes on with what another process renewed", async () => {
    const counted: Broken = {};
    const [a, b] = [await replica(undefined, counted), await replica()];
    await a.signIn("first");
    const sent = sentFrom();
    counted.turns = 0;
    const renewed = async () => {
      await expire(b);
      await b.callPds();
      sent.length = 0;
    };
    expect((await viewAround(a, renewed)).after).toEqual([fine, fine]);
    expect(sent).toEqual(["at-1-1", "at-1-1"]);
  });

  test("renews credentials that are about to end", async () => {
    const a = await replica();
    await a.signIn("first");
    const sent = sentFrom();
    // They last an hour; the library renews what has less than ten seconds left.
    const almostOver = async () => void setSystemTime(Date.now() + 3_595_000);
    try {
      expect((await viewAround(a, almostOver)).after).toEqual([fine, fine]);
    } finally {
      setSystemTime();
    }
    expect(sent).toEqual(["at-1-0", "at-1-0", "at-1-1", "at-1-1"]);
  });

  test("keeps what a renewal brings that was under way when the reader's time ended", async () => {
    const a = await replica();
    await a.signIn("first");
    await expire(a);
    const [spent, late] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    server.refreshed = async () => {
      spent.resolve();
      await late.promise;
    };
    const reading = inReadTime(
      () => asOneView(() => read(a)),
      () => "late",
      1_000,
    );
    await spent.promise;
    expect(await reading).toBe("late");
    late.resolve();
    await until(async () => (await a.sessionStore.get(did))?.tokenSet.access_token === "at-1-1");
    expect((await a.callPds()).kind).toBe("ok");
    expect(await browsers()).toEqual(["first"]);
  });

  test("asks anew where the member's server is once they are known to have moved", async () => {
    let known: URL | undefined;
    const a = await replica(undefined, {}, { oauth: identity.oauth, knownPds: () => known });
    await a.signIn("first");
    const sent = sentFrom();
    const moved = async () => void (known = new URL("https://elsewhere.dev"));
    // Where reads of their pictures are counted (modules/image/private-reads.ts).
    expect(await a.grantServer(did)).toBe(new URL(PDS).host);
    expect((await viewAround(a, moved)).after).toEqual([fine, fine]);
    // A renewal is what asks (oauth-client.ts `followingMoves`).
    expect(sent.slice(2)).not.toContain("at-1-0");
    expect(await a.grantServer(did)).toBe("elsewhere.dev");
    expect(await a.grantServer("did:plc:zzzzzzzzzzzzzzzzzzzzzzzz" as typeof did)).toBeUndefined();
  });

  test("renews credentials the server refuses before they end", async () => {
    const a = await replica();
    await a.signIn("first");
    const { answer } = server;
    // As a server that ended access tokens early: at-1-0 is refused from now on, its grant is not.
    const refuseOld = async () => {
      server.answer = async (request) =>
        request.headers.get("authorization") === "DPoP at-1-0"
          ? new Response("{}", { status: 401, headers: { "www-authenticate": 'DPoP error="invalid_token"' } })
          : answer(request);
    };
    expect((await viewAround(a, refuseOld)).after).toEqual([fine, fine]);
    expect(await browsers()).toEqual(["first"]);
  });
});

test("a call that finds a third sign-in when it goes on with the second one's credentials asks to try again", async () => {
  // The credentials are read for the restore, the first request, the second, a new restore, and the second once more.
  const pause = pauseAt(5, /^\s*select .*"oauth_session"/i);
  const [a, b] = [await replica(pause), await replica()];
  await b.signIn("first");
  const calling = callAround(a, () => b.signIn("second"));
  await Promise.race([pause.reached, calling]);
  await loseLocks();
  await b.signIn("third");
  pause.resume();
  expect(await calling).toEqual({ kind: "transient", code: "pds_unavailable" });
  expect((await b.sessionStore.get(did))?.tokenSet.access_token).toBe("at-3-0");
  expect(await browsers()).toEqual(["first", "second", "third"]);
});

test("an older call that waits for the renewal of a second sign-in's credentials is not handed them", async () => {
  // Both run under one lock, as in an erasure, so the library would give the older one what the renewal brings.
  const [a, b] = [await replica(), await replica()];
  await b.signIn("first");
  const older = Promise.withResolvers<Parameters<PdsOperation<void>>[0]>();
  await a.pdsCall(null, did, async (xrpc) => older.resolve(xrpc), { idempotent: true });
  const agent = await older.promise;
  await b.signIn("second");
  await expire(b);
  const [renewing, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  server.refreshed = async () => {
    renewing.resolve();
    await goOn.promise;
  };
  const answers = await a.signInLock.exclusive(did, async () => {
    const newer = a.callPds();
    await renewing.promise;
    const waiting = agent.com.atproto.server.getSession();
    await Bun.sleep(50);
    goOn.resolve();
    return Promise.allSettled([newer, waiting]);
  });
  expect(answers).toMatchObject([
    { status: "fulfilled", value: { kind: "ok" } },
    { status: "fulfilled", value: { data: { did } } },
  ]);
  expect((await b.sessionStore.get(did))?.tokenSet.access_token).toBe("at-2-1");
  expect(await browsers()).toEqual(["first", "second"]);
});

// A refresh token works once, and the server ends a grant whose spent token comes back.
describe("a renewal whose answer is lost after the server spent the refresh token", () => {
  const lostAnswer = async () => {
    const [a, b] = [await replica(), await replica()];
    await a.signIn("first");
    await expire(a);
    server.refreshed = async () => {
      server.refreshed = async () => {};
      throw new TypeError("fetch failed");
    };
    return { a, b };
  };

  test("asks to try again, and then ends the credentials, since none that work are left; the browser stays signed in", async () => {
    const { a } = await lostAnswer();
    expect((await a.callPds()).kind).toBe("transient");
    expect(await browsers()).toEqual(["first"]);
    expect(await a.callPds()).toEqual({ kind: "auth_dead" });
    expect(await a.sessionStore.get(did)).toBeUndefined();
    expect(await browsers()).toEqual(["first"]);
  });

  test("keeps every browser signed in when the member signs in again before the next try", async () => {
    const { a, b } = await lostAnswer();
    expect((await a.callPds()).kind).toBe("transient");
    await b.signIn("second");
    expect((await a.callPds()).kind).toBe("ok");
    expect(await browsers()).toEqual(["first", "second"]);
  });

  test("leaves a sign-in alone that finishes while the next try is being refused", async () => {
    const pause = pauseAt(1);
    const [a, b] = [await replica(pause), (await lostAnswer()).a];
    expect((await b.callPds()).kind).toBe("transient");
    const refused = a.callPds();
    await Promise.race([pause.reached, refused]);
    await loseLocks();
    await b.signIn("second");
    pause.resume();
    expect((await refused).kind).not.toBe("auth_dead");
    expect(await browsers()).toEqual(["first", "second"]);
    expect((await b.callPds()).kind).toBe("ok");
  });
});

test("a request that has called the member's PDS before a second sign-in can call it after", async () => {
  const [a, b] = [await replica(), await replica()];
  await a.signIn("first");
  const request = { memo: new Map(), deadline: AbortSignal.timeout(20_000), deadlineAt: performance.now() + 20_000 };
  const call = () => a.pdsCall(request, did, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true });
  expect((await call()).kind).toBe("ok");
  await b.signIn("second");
  expect((await call()).kind).toBe("ok");
  expect((await call()).kind).toBe("ok");
  expect(await browsers()).toEqual(["first", "second"]);
});

test("the chat key copy can still read which permissions the member's token holds", async () => {
  const a = await replica();
  await a.signIn("only");
  const read = await a.pdsCall(
    null,
    did,
    (agent) => (agent.sessionManager as unknown as Awaited<ReturnType<typeof a.client.restore>>).getTokenInfo(false),
    { idempotent: true },
  );
  expect(read).toMatchObject({ kind: "ok", value: { scope: SCOPE } });
});

test("the daily check of an old grant leaves a sign-in on another replica alone", async () => {
  const pause = pauseAt(2);
  const [a, b] = [await replica(pause), await replica()];
  await b.signIn("old");
  server.refuseRefresh = true;
  await expire(b);
  const checking = a.liveGrants.check(did, AbortSignal.timeout(5_000));
  await Promise.race([pause.reached, checking]);
  server.refuseRefresh = false;
  await b.signIn("new");
  pause.resume();
  await checking;
  expect(await browsers()).toContain("new");
  expect((await b.callPds()).kind).toBe("ok");
});

// The library takes any TypeError met while restoring for credentials it cannot read, and deletes them.
for (const part of ["store", "lock"] as const) {
  test(`a TypeError from the driver under the ${part} is an outage, not the end of the member's sessions`, async () => {
    const broken: Broken = {};
    const a = await replica(undefined, broken);
    await a.signIn("only");
    broken[part] = new TypeError("undefined is not an object");
    expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
    expect(await browsers()).toEqual(["only"]);
    expect((await a.callPds()).kind).toBe("ok");
  });
}

test("a sign-out's revoke that answers too late leaves the next sign-in alone", async () => {
  const [a, b] = [await replica(), await replica()];
  await b.signIn("old");
  const revoked = Promise.withResolvers<void>();
  server.revoking = revoked.promise;
  const patience = new AbortController();
  const ending = grantOf(a).endIfLast(did, signedOut, patience.signal);
  await until(() => server.revoked.length > 0);
  patience.abort();
  await ending;
  expect(await browsers()).toEqual([]);
  server.revoking = Promise.resolve();
  await b.signIn("new");
  revoked.resolve();
  await Bun.sleep(200);
  expect(await browsers()).toEqual(["new"]);
  // That sign-in asked again for the old one to be ended.
  expect(await sql("SELECT count(*) FROM app.replaced_grant")).toBe("0");
  expect((await b.callPds()).kind).toBe("ok");
});

/** The database refuses every connection, as while Postgres restarts, until `end`. Other databases stay up. */
async function outage() {
  const server = (text: string) => postgres.sql(process.env.PGDATABASE ?? "postgres", text);
  await server(`ALTER DATABASE ${database} WITH ALLOW_CONNECTIONS false`);
  await server(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}'`);
  return { end: () => server(`ALTER DATABASE ${database} WITH ALLOW_CONNECTIONS true`) };
}

// A refresh token works once. When the new set cannot be stored, the library revokes it and deletes the old one, so a
// failure to write must be waited out while there is still a set to keep.
describe("a renewed token set that cannot be stored at once", () => {
  const access = async (on: Replica) => (await on.sessionStore.get(did))?.tokenSet.access_token;

  test("is stored when Postgres is back after some seconds, and the member stays signed in", async () => {
    const a = await replica();
    await a.signIn("only");
    await expire(a);
    let over: Promise<unknown> = Promise.resolve();
    server.refreshed = async () => {
      const { end } = await outage();
      over = Bun.sleep(3_000).then(end);
    };
    const answer = await a.callPds();
    await over;
    expect(answer.kind).toBe("ok");
    expect(await access(a)).toBe("at-1-1");
    expect(await browsers()).toEqual(["only"]);
    expect(server.revoked).toEqual([]);
  }, 20_000);

  test("is given up while other requests still wait for the lock, not later", async () => {
    const broken: Broken = {};
    const a = await replica(undefined, broken);
    await a.signIn("only");
    await expire(a);
    broken.writes = "before";
    const from = performance.now();
    expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
    expect(performance.now() - from).toBeLessThan(10_000);
  }, 20_000);

  test("is kept when it was stored but the answer was lost", async () => {
    const broken: Broken = {};
    const a = await replica(undefined, broken);
    await a.signIn("only");
    await expire(a);
    broken.writes = "after";
    setTimeout(() => delete broken.writes, 1_000);
    expect((await a.callPds()).kind).toBe("ok");
    expect(await access(a)).toBe("at-1-1");
    expect(server.revoked).toEqual([]);
  });

  /** Replica `a` has renewed, cannot write, and has lost its lock; `meanwhile` happens on `b`; then `a` can write. */
  async function whileWaiting(meanwhile: (b: Replica) => Promise<void>) {
    const broken: Broken = {};
    const [a, b] = [await replica(undefined, broken), await replica()];
    await b.signIn("old");
    await expire(b);
    const renewed = Promise.withResolvers<void>();
    server.refreshed = async () => {
      broken.writes = "before";
      await loseLocks();
      renewed.resolve();
    };
    const waiting = a.callPds();
    await renewed.promise;
    await meanwhile(b);
    delete broken.writes;
    await waiting;
    return b;
  }

  test("never replaces the credentials of a sign-in that finished meanwhile", async () => {
    const b = await whileWaiting((other) => other.signIn("new"));
    expect(await access(b)).toBe("at-2-0");
    expect(await browsers()).toContain("new");
    expect((await b.callPds()).kind).toBe("ok");
  });

  test("never brings back credentials a sign-out deleted meanwhile, and ends at the server", async () => {
    const b = await whileWaiting((other) =>
      other.signInLock.exclusive(did, () => signedOut().then(() => other.signInLock.tokenSets.del(did))),
    );
    expect(await access(b)).toBeUndefined();
    expect(await browsers()).toEqual([]);
    expect(server.revoked).toContain("rt-1-1");
  });
});

test("a stored key the library cannot load is an outage, not the end of the member's sessions", async () => {
  const a = await replica();
  await a.signIn("only");
  let key: SavedSession["dpopJwk"] | undefined;
  await restored(a, (saved) => {
    key = saved.dpopJwk;
    return { ...saved, dpopJwk: null };
  });
  expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
  expect(await browsers()).toEqual(["only"]);
  await restored(a, (saved) => ({ ...saved, dpopJwk: key }));
  expect((await a.callPds()).kind).toBe("ok");
});

/** Every replica loses its sign-in locks, as when its connections went. */
const loseLocks = () => sql(END_LEASES);

const grantOf = (on: Replica) => grantOver(on);

// The lock of a sign-in or a sign-out can go while the work goes on. What it still writes or deletes
// must then leave alone what the other replica stored since. Each case runs with either replica as the one that fails.
for (const failing of ["first", "second"] as const) {
  describe(`when the ${failing} replica loses the account's lock`, () => {
    const access = async (on: Replica) => (await on.sessionStore.get(did))?.tokenSet.access_token;
    const pair = async (broken: Broken = {}, pause?: ReturnType<typeof pauseAt>) => {
      const one = failing === "first" ? await replica(pause, broken) : await replica();
      const two = failing === "first" ? await replica() : await replica(pause, broken);
      return failing === "first" ? { a: one, b: two } : { a: two, b: one };
    };
    /** `a` stops while it asks the server to revoke the old credentials; its lock goes; `meanwhile`; then it goes on. */
    async function revokingAt(work: () => Promise<unknown>, meanwhile: () => Promise<void>) {
      const revoked = Promise.withResolvers<void>();
      server.revoking = revoked.promise;
      const asked = server.revoked.length;
      const working = work().then(
        () => "done",
        () => "failed",
      );
      await until(() => server.revoked.length > asked);
      await loseLocks();
      server.revoking = Promise.resolve();
      await meanwhile();
      revoked.resolve();
      return working;
    }

    test("in a sign-in that has stored its credentials, both it and a newer sign-in stay", async () => {
      const { a, b } = await pair();
      await b.signIn("old");
      expect(
        await revokingAt(
          () => a.signIn("earlier"),
          () => b.signIn("new"),
        ),
      ).toBe("done");
      expect(await access(b)).toBe("at-3-0");
      expect((await browsers()).sort()).toEqual(["earlier", "new", "old"]);
      expect((await b.callPds()).kind).toBe("ok");
    });

    test("right before a sign-in stores its credentials, it does not write over a newer sign-in", async () => {
      const pause = pauseAt(1, STORES_A_SIGN_IN);
      const { a, b } = await pair({}, pause);
      await b.signIn("old");
      const stale = a.signIn("stale").then(
        () => "done",
        () => "failed",
      );
      await pause.reached;
      await loseLocks();
      await b.signIn("new");
      pause.resume();
      expect(await stale).toBe("failed");
      expect(await access(b)).toBe("at-3-0");
      expect(await browsers()).toEqual(["old", "new"]);
      expect((await b.callPds()).kind).toBe("ok");
    });

    test("in a sign-in, it brings nothing back after a sign-out", async () => {
      const { a, b } = await pair();
      await b.signIn("old");
      await revokingAt(
        () => a.signIn("stale"),
        () => grantOf(b).endIfLast(did, signedOut, AbortSignal.timeout(5_000)),
      );
      expect(await access(b)).toBeUndefined();
      expect(await browsers()).toEqual([]);
    });

    test("right before a sign-in stores its credentials, it brings nothing back after a sign-out", async () => {
      const pause = pauseAt(1, STORES_A_SIGN_IN);
      const { a, b } = await pair({}, pause);
      await b.signIn("old");
      const late = a.signIn("late").then(
        () => "done",
        () => "failed",
      );
      await pause.reached;
      await loseLocks();
      await grantOf(b).endIfLast(did, signedOut, AbortSignal.timeout(5_000));
      pause.resume();
      expect(await late).toBe("failed");
      expect(await access(b)).toBeUndefined();
      expect(await browsers()).toEqual([]);
    });

    test("in a sign-out, it does not end a newer sign-in", async () => {
      const { a, b } = await pair();
      await b.signIn("old");
      await revokingAt(
        () => grantOf(a).endIfLast(did, signedOut, AbortSignal.timeout(5_000)),
        () => b.signIn("new"),
      );
      expect(await access(b)).toBe("at-2-0");
      expect(await browsers()).toContain("new");
      expect((await b.callPds()).kind).toBe("ok");
    });

    test("in a sign-out whose revoke fails, its own cleanup does not end a newer sign-in", async () => {
      const { a, b } = await pair();
      await b.signIn("old");
      const patience = new AbortController();
      const ending = grantOf(a).endIfLast(did, signedOut, patience.signal);
      const revoked = Promise.withResolvers<void>();
      server.revoking = revoked.promise;
      await until(() => server.revoked.length > 0);
      await loseLocks();
      // The stand-in holds back only the first revoke, so the new sign-in is stored before the sign-out gives up.
      server.revoking = Promise.resolve();
      await b.signIn("new");
      patience.abort();
      await ending.catch(() => undefined);
      expect(await access(b)).toBe("at-2-0");
      revoked.resolve();
      await Bun.sleep(100);
      expect(await access(b)).toBe("at-2-0");
      expect(await browsers()).toContain("new");
    });
  });
}

// The other replica has read the old credentials and is about to store its own when the sign-out that lost its lock goes
// on: it takes out of use only the ones it began with, and never what is stored since.
describe("a sign-out that lost the account's lock, while another replica is about to store a sign-in", () => {
  let resume = () => {};
  // A test that failed leaves nobody waiting.
  afterEach(() => resume());
  async function pair() {
    const pause = pauseAt(1, STORES_A_SIGN_IN);
    resume = pause.resume;
    const [a, b] = [await replica(), await replica(pause)];
    await a.signIn("old");
    let signingIn: Promise<string> | undefined;
    /** `a` loses its lock, and `b` begins to sign in and stops before it stores anything. */
    const overtake = async () => {
      await loseLocks();
      signingIn = b.signIn("new").then(
        () => "done",
        () => "failed",
      );
      await pause.reached;
    };
    const signedIn = async () => {
      pause.resume();
      const outcome = await signingIn;
      return { outcome, access: (await b.sessionStore.get(did))?.tokenSet.access_token, browsers: await browsers() };
    };
    return { a, overtake, signedIn };
  }
  const NEW = { outcome: "done", access: "at-2-0", browsers: ["new"] };

  test("after it counted no session, asks the server for nothing and deletes nothing", async () => {
    const { a, overtake, signedIn } = await pair();
    const ending = grantOf(a).endIfLast(
      did,
      () =>
        signedOut()
          .then(overtake)
          .then(() => 0),
      AbortSignal.timeout(20_000),
    );
    await expect(ending).rejects.toThrow("lost");
    expect(server.revoked).toEqual([]);
    expect(await signedIn()).toEqual(NEW);
  });

  test("while the server revokes the old credentials, deletes nothing", async () => {
    const { a, overtake, signedIn } = await pair();
    const revoked = Promise.withResolvers<void>();
    server.revoking = revoked.promise;
    const ending = grantOf(a).endIfLast(did, signedOut, AbortSignal.timeout(60_000));
    await until(() => server.revoked.length > 0);
    server.revoking = Promise.resolve();
    await overtake();
    revoked.resolve();
    await ending;
    expect(await signedIn()).toEqual(NEW);
  });

  test("when it stops waiting for the server, deletes nothing, then or once the server answers", async () => {
    const { a, overtake, signedIn } = await pair();
    const revoked = Promise.withResolvers<void>();
    server.revoking = revoked.promise;
    const patience = new AbortController();
    const ending = grantOf(a).endIfLast(did, signedOut, patience.signal);
    await until(() => server.revoked.length > 0);
    server.revoking = Promise.resolve();
    await overtake();
    patience.abort();
    await ending;
    revoked.resolve();
    await Bun.sleep(100);
    expect(await signedIn()).toEqual(NEW);
  });
});

test("a deleted account's revoke, which holds no sign-in lock, leaves a newer sign-in alone when it answers late", async () => {
  const [a, b] = [await replica(), await replica()];
  await b.signIn("old");
  const revoked = Promise.withResolvers<void>();
  server.revoking = revoked.promise;
  await signedOut();
  await grantOf(a).end(did, AbortSignal.timeout(300));
  expect(await a.sessionStore.get(did)).toBeUndefined();
  server.revoking = Promise.resolve();
  await b.signIn("new");
  revoked.resolve();
  await Bun.sleep(200);
  expect(await browsers()).toEqual(["new"]);
  expect((await b.callPds()).kind).toBe("ok");
});

test("a deleted account's end that reads only after a newer sign-in does not end that one", async () => {
  const pause = pauseAt(2, /^\s*select .*"oauth_session"/i);
  const [a, b] = [await replica(pause), await replica()];
  await b.signIn("old");
  await signedOut();
  const ending = grantOf(a)
    .end(did, AbortSignal.timeout(5_000))
    .catch(() => undefined);
  await pause.reached;
  await loseLocks();
  await b.signIn("new");
  const revoked = [...server.revoked];
  pause.resume();
  await ending;
  expect(server.revoked).toEqual(revoked);
  expect(await browsers()).toEqual(["new"]);
  expect((await b.callPds()).kind).toBe("ok");
});

test("the account's credentials are ended while a sign-in still ends the old ones: none are left", async () => {
  const [a, b] = [await replica(), await replica()];
  await b.signIn("old");
  const revoked = Promise.withResolvers<void>();
  server.revoking = revoked.promise;
  const signingIn = b.signIn("late").then(
    () => "done",
    () => "failed",
  );
  await until(() => server.revoked.length > 0);
  await signedOut();
  await grantOf(a).end(did, AbortSignal.timeout(300));
  server.revoking = Promise.resolve();
  revoked.resolve();
  // It had come first, with its session, and both are gone.
  expect(await signingIn).toBe("done");
  expect(await a.sessionStore.get(did)).toBeUndefined();
  expect(await browsers()).toEqual([]);
  expect(await sql("SELECT count(*) FROM app.replaced_grant")).toBe("0");
});

test("a deleted account's revoke does not take a sign-in that finished before it could read", async () => {
  const pause = pauseAt(2, /^\s*select .*"oauth_session"/i);
  const [a, b] = [await replica(pause), await replica()];
  await b.signIn("old");
  // The first read tells which credentials are to end, the second is the library's, for the ones to revoke.
  await signedOut();
  const ending = grantOf(a)
    .end(did, AbortSignal.timeout(5_000))
    .then(
      () => "ended",
      () => "failed",
    );
  await pause.reached;
  await loseLocks();
  await b.signIn("new");
  const revoked = [...server.revoked];
  pause.resume();
  // The erasure hears that credentials are left, so it counts as unfinished and is tried again.
  expect(await ending).toBe("failed");
  expect(server.revoked).toEqual(revoked);
  expect(await browsers()).toContain("new");
  expect((await b.callPds()).kind).toBe("ok");
});

describe("unset's grant on a community", () => {
  // The stand-in server's one account plays the community here.
  const grantsOn = (on: Replica) => {
    const store = on.groupGrants.forMember(FOUNDER);
    return { store, client: on.clientFor(store) };
  };
  const stored = async (on: Replica) => (await on.groupGrants.forMember(FOUNDER).get(did))?.tokenSet.access_token;
  const found = async (on: Replica) => {
    await on.signIn("founder");
    const saved = await on.sessionStore.get(did);
    if (saved === undefined) throw new Error("no credentials are stored");
    await on.groupGrants.forMember(FOUNDER).set(did, saved);
  };

  test("keeps a renewal through a storage outage", async () => {
    const broken: Broken = {};
    const [a, b] = [await replica(undefined, broken), await replica()];
    await found(a);
    server.refreshed = async () => {
      broken.writes = "before";
      setTimeout(() => delete broken.writes, 3_000);
    };
    await grantsOn(a).client.restore(did, true);
    expect(await stored(b)).toBe("at-1-1");
  }, 20_000);

  test("does not come back when it is deleted during a renewal", async () => {
    const [a, b] = [await replica(), await replica()];
    await found(a);
    server.refreshed = async () => grantsOn(b).store.del(did);
    await grantsOn(a)
      .client.restore(did, true)
      .catch(() => undefined);
    expect(await stored(b)).toBeUndefined();
  });

  test("keeps what another replica stored during a renewal", async () => {
    const [a, b] = [await replica(), await replica()];
    await found(a);
    server.refreshed = async () => {
      const renewing = grantsOn(b).store;
      const saved = await renewing.get(did);
      if (saved === undefined) throw new Error("no credentials are stored");
      await renewing.set(did, { ...saved, tokenSet: { ...saved.tokenSet, access_token: "newer" } });
    };
    await grantsOn(a)
      .client.restore(did, true)
      .catch(() => undefined);
    expect(await stored(b)).toBe("newer");
  });
});

describe("the time a renewal takes", () => {
  test("fits the wait of another replica: a slow server, then no storage, and both callers are answered", async () => {
    const broken: Broken = {};
    const [a, b] = [await replica(undefined, broken), await replica()];
    await a.signIn("only");
    await expire(a);
    const spent = Promise.withResolvers<void>();
    server.refreshed = async () => {
      spent.resolve();
      broken.writes = "before";
      await Bun.sleep(4_000);
      setTimeout(() => delete broken.writes, 4_000);
    };
    const renewing = a.callPds();
    await spent.promise;
    expect([(await b.callPds()).kind, (await renewing).kind]).toEqual(["ok", "ok"]);
    expect(await browsers()).toEqual(["only"]);
  }, 20_000);

  test("ends before another replica gives up waiting, also when storage never comes back", async () => {
    const broken: Broken = {};
    const [a, b] = [await replica(undefined, broken), await replica()];
    await a.signIn("only");
    await expire(a);
    const spent = Promise.withResolvers<void>();
    server.refreshed = async () => {
      spent.resolve();
      broken.writes = "before";
      await Bun.sleep(4_000);
    };
    const renewing = a.callPds();
    await spent.promise;
    expect(await b.callPds()).not.toMatchObject({ kind: "transient", code: "lock_timeout" });
    expect((await renewing).kind).toBe("transient");
  }, 30_000);
});

describe("a process told to stop", () => {
  test("finishes a slow renewal through a storage outage before it exits", async () => {
    const a = await replica();
    await a.signIn("only");
    await expire(a);
    const child = Bun.spawn([process.execPath, `${import.meta.dir}/test-stopping-process.ts`], {
      env: {
        ...process.env,
        GRANTS_POSTGRES: JSON.stringify(await postgres.connectionAs(database, "backend")),
        GRANTS_SLOW_MS: "6000",
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    const reader = child.stdout.getReader();
    /** Reads on until the process says `word`; the time a storage outage may last runs from when it is refused. */
    const says = async (word: string) => {
      for (let said = ""; !said.includes(word);) {
        const { done, value } = await reader.read();
        if (done) throw new Error(`the process ended without saying "${word}"`);
        said += new TextDecoder().decode(value);
      }
    };
    try {
      await says("spent");
      child.kill("SIGTERM");
      const { end } = await outage();
      void child.stdin.write("answer\n");
      await child.stdin.end();
      await says("refused");
      await end();
      expect(await child.exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
    expect((await a.sessionStore.get(did))?.tokenSet.access_token).toBe("at-1-1");
    expect(await browsers()).toEqual(["only"]);
  }, 40_000);

  test("spends no refresh token any more, and still uses credentials that are fresh", async () => {
    const [a, b] = [await replica(), await replica()];
    await a.signIn("only");
    await a.finishRenewals();
    expect((await a.callPds()).kind).toBe("ok");
    await expire(b);
    expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
    expect((await b.callPds()).kind).toBe("ok");
    expect((await b.sessionStore.get(did))?.tokenSet.access_token).toBe("at-1-1");
  });
});

describe("a write under a lease on the member's page", () => {
  const record = { $type: "sh.unset.card", text: "Hello" };
  const write = (on: Replica, stillHeld: () => Promise<boolean>) =>
    on.pdsCall(
      null,
      did,
      (xrpc) => xrpc.com.atproto.repo.putRecord({ repo: did, collection: record.$type, rkey: "a", record }),
      {
        idempotent: true,
        lease: { stillHeld },
      },
    );
  let renewed: number;
  let arrived: number;
  /** A member just signed in, from whom on every renewal and request is counted. */
  async function signedIn() {
    const one = await replica();
    await one.signIn("first");
    [renewed, arrived] = [0, 0];
    server.refreshed = async () => void (renewed += 1);
    server.called = async () => void (arrived += 1);
    return one;
  }

  test("is not sent when the lease goes while its token is renewed, and the renewal is kept", async () => {
    const one = await signedIn();
    await expire(one);
    const asked: number[] = [];
    const stillHeld = async () => {
      asked.push(renewed);
      return renewed === 0;
    };
    expect(await write(one, stillHeld)).toEqual({
      kind: "transient",
      code: "pds_unavailable",
      wroteNothing: "not_sent",
    });
    // Asked once, with the token renewed.
    expect([asked, renewed, arrived]).toEqual([[1], 1, 0]);
    expect((await one.callPds()).kind).toBe("ok");
    expect(renewed).toBe(1);
  });

  test("asks again before the request goes out with a renewed token", async () => {
    const one = await signedIn();
    server.refused.add("1");
    let asked = 0;
    expect((await write(one, async () => ++asked === 1)).kind).toBe("transient");
    expect([asked, arrived]).toEqual([2, 1]);
  });
});

test("a renewal that lost the account's lock while it read the credentials spends no refresh token", async () => {
  const one = await replica();
  await one.signIn("first");
  await expire(one);
  let renewed = 0;
  server.refreshed = async () => void (renewed += 1);
  const pause = pauseAt(1, /^\s*select.*"oauth_session"/is);
  const slow = await replica(pause);
  const call = slow.callPds();
  await pause.reached;
  expect(await sql("SELECT count(*) FROM app.work_lease WHERE expires_at > now()")).toBe("1");
  await sql(END_LEASES);
  pause.resume();
  expect(await call).toMatchObject({ kind: "transient" });
  expect(renewed).toBe(0);
  expect((await one.callPds()).kind).toBe("ok");
  expect([renewed, await browsers()]).toEqual([1, ["first"]]);
});

test("a member whose space others could read finds both notices in their list, and the call goes on", async () => {
  await (await replica()).signIn("browser");
  const pools = { pool: open[0] as Pool, lockPool: open[1] as Pool };
  const userOf = (who: string) => sql(`SELECT "userId" FROM auth."session" WHERE did = '${who}'`);
  const { pdsCall } = await memberGrants(pools, server, undefined, undefined, userOf);
  let isOpen = true;
  const correct = async () => !(isOpen = false);
  const write: PdsOperation<string> = async () => {
    if (isOpen) throw new SpaceRulesError({ spaceType: "sh.unset.space.friends", open: true, correct });
    return "written";
  };
  expect(await pdsCall(null, did, write, { idempotent: false })).toEqual({ kind: "ok", value: "written" });
  expect(await sql("SELECT reason, topic FROM app.notification WHERE reason LIKE 'space%' ORDER BY reason")).toBe(
    "space_closed|what you share with friends\nspace_open|what you share with friends",
  );
});
