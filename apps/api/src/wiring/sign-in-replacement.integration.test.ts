// What a sign-in leaves behind for an account that already has one: a refused, failed or interrupted sign-in leaves the
// old one working, and an accepted one takes its place. Real Postgres, stores, locks and OAuth library, on two API
// replicas; the authorization server and the PDS are stand-ins.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createGrant, type FinishFailure } from "../libs/atproto/oauth/grant.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { did, identity, otherDid, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Did } from "../shared/identity/index.ts";
import { memberGrants, sealer, sealerWith, silent } from "./test-member-grants.ts";

const NONCE = `${"A".repeat(42)}Q`;
const OTHER_NONCE = `${"B".repeat(42)}Q`;
const NO_SPACES = SCOPE.split(" ")
  .filter((scope) => !scope.startsWith("space:"))
  .join(" ");
const refusal = (status: number, error: string) => () => Response.json({ error }, { status });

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
  await signUp(sql, did, otherDid);
  server = standInServer();
});
afterEach(async () => {
  // At once: a process that is gone never answers what still waits.
  for (const pool of open.splice(0)) await pool.close({ timeout: 0 });
});

const sql = (text: string) => postgres.sql(database, text);
const sessions = async (of: Did = did) =>
  (await sql(`SELECT token FROM auth."session" WHERE did = '${of}' ORDER BY token`)).split("\n").filter(Boolean);

/** Stands before each write or read of a grant, the way a failing or dying Postgres connection would. */
type Write = (send: () => Promise<unknown>) => Promise<unknown>;

/** A query with `stand` in its way. Like the driver's own it is sent once awaited, for its rows or for their `values()`. */
const standing = (stand: Write, query: () => ReturnType<Pool["unsafe"]>) => ({
  then: (...settled: Parameters<Promise<unknown>["then"]>) => stand(async () => query()).then(...settled),
  values: () => stand(async () => query().values()),
});

/** One API process. */
async function replica(write: Write = (send) => send(), read: Write = (send) => send(), seal = sealer) {
  const [pool, lockPool] = [
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
  ];
  open.push(pool, lockPool);
  /** How often a write and a read of a grant came by, so that a test knows its fault was the one that happened. */
  const met = { writes: 0, reads: 0 };
  const watched = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => pool(strings, ...values), {
    unsafe: (text: string, params: unknown[]) =>
      /^\s*(insert|update|with).*oauth_session/is.test(text)
        ? standing(
            (send) => {
              met.writes += 1;
              return write(send);
            },
            () => pool.unsafe(text, params),
          )
        : /^\s*select "sealed".*oauth_session/is.test(text)
          ? standing(
              (send) => {
                met.reads += 1;
                return read(send);
              },
              () => pool.unsafe(text, params),
            )
          : pool.unsafe(text, params),
    options: pool.options,
  }) as unknown as Pool;
  const grants = await memberGrants({ pool: watched, lockPool }, server, undefined, seal);
  const grant = createGrant({ ...grants.signInParts, resolveHandle: identity.resolve, log: silent });
  /** The browser holding `nonce` asks for `account`: the answer its server will send it back with. */
  async function start(nonce = NONCE, account: Did = did): Promise<URLSearchParams> {
    const started = await grant.start(account, nonce, AbortSignal.timeout(5_000));
    if (!started.ok) throw new Error(started.reason);
    return new URLSearchParams({ code: "code", iss: PDS, state: server.lastState });
  }
  return {
    met,
    start,
    /** The callback, up to the browser's session row, as the sign-in route runs one. */
    finish: (answer: URLSearchParams, browser: string, nonce = NONCE, addSession: Write = (send) => send()) =>
      grant
        .finish(answer, nonce, async (of) => ({
          ok: true,
          admit: async () => {
            const session = crypto.randomUUID();
            await addSession(() =>
              sql(`INSERT INTO auth."session" (id, "expiresAt", token, "updatedAt", "userId", did)
                SELECT '${session}', now() + interval '7 days', '${browser}', now(), "userId", '${of}' FROM auth.account WHERE "accountId" = '${of}'`),
            );
            const undo = () => sql(`DELETE FROM auth."session" WHERE token = '${browser}'`);
            return { result: "signed in" as const, session, undo: async () => void (await undo()) };
          },
        }))
        .then((finished) => (finished.ok ? finished.result : finished.reason)),
    end: () => grant.end(did, AbortSignal.timeout(5_000)),
    /** The hourly cleanup, as if `minutes` had passed. */
    async cleanUp(minutes = 2) {
      await sql(`UPDATE app.replaced_grant SET replaced_at = replaced_at - interval '${minutes} minutes'`);
      return grant.endReplaced(AbortSignal.timeout(5_000));
    },
    /** Whether the member can still use their PDS through unset. */
    works: async (of: Did = did) =>
      (await grants.pdsCall(null, of, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true })).kind,
  };
}

/** A member with one browser signed in, whose grant is the server's first. */
async function signedIn(account: Did = did) {
  const api = await replica();
  server.account = account;
  expect(await api.finish(await api.start(NONCE, account), "first")).toBe("signed in");
  server.account = did;
  return api;
}
/** The grants the server still honours, oldest first, of `count` sign-ins. */
const live = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index + 1)).filter(
    (signIn) => !server.revoked.some((token) => token.split("-")[1] === signIn),
  );

describe("a refused sign-in leaves the old one as it was", () => {
  const refused: { name: string; spoil: () => void; reason: FinishFailure }[] = [
    { name: "private spaces unticked", spoil: () => (server.scope = NO_SPACES), reason: "scope_missing" },
    {
      name: "a server without spaces",
      spoil: () => (server.spaces = refusal(501, "MethodNotImplemented")),
      reason: "spaces_unsupported",
    },
    {
      name: "a server that does not say, 400",
      spoil: () => (server.spaces = refusal(400, "InvalidRequest")),
      reason: "pds_unreachable",
    },
    {
      name: "a server that does not say, 404",
      spoil: () => (server.spaces = refusal(404, "NotFound")),
      reason: "pds_unreachable",
    },
    {
      name: "a server that is down",
      spoil: () => (server.spaces = refusal(503, "NotReady")),
      reason: "pds_unreachable",
    },
    {
      name: "an answer that is no list",
      spoil: () => (server.spaces = () => Response.json({})),
      reason: "pds_unreachable",
    },
    {
      name: "a new token its own PDS refuses",
      spoil: () => server.refused.add("2"),
      reason: "pds_unreachable",
    },
  ];
  test.each(refused)("$name", async ({ spoil, reason }) => {
    const api = await signedIn();
    const answer = await api.start();
    spoil();
    expect(await api.finish(answer, "second")).toBe(reason);
    [server.scope, server.spaces] = [SCOPE, undefined];
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first"]);
    expect(live(2)).toEqual(["1"]);
  });

  test("another account picked than the one typed: both keep what they had", async () => {
    const api = await signedIn(otherDid);
    const answer = await api.start(NONCE, did);
    server.account = otherDid;
    expect(await api.finish(answer, "second")).toBe("account_mismatch");
    expect(await api.works(otherDid)).toBe("ok");
    expect(await sessions(otherDid)).toEqual(["first"]);
    expect(live(2)).toEqual(["1"]);
  });

  // The answer only goes where the server sent the member, so one that lands elsewhere is not to be used again.
  test.each([
    ["another browser", OTHER_NONCE],
    ["a browser without a nonce", ""],
  ])("%s: it ends the sign-in it was for, and nothing else", async (_name, nonce) => {
    const api = await signedIn();
    const [answer, waiting] = [await api.start(), await api.start()];
    expect(await api.finish(answer, "other", nonce)).toBe("state_mismatch");
    expect(await api.finish(answer, "second")).toBe("expired");
    expect(await sessions()).toEqual(["first"]);
    expect(await api.works()).toBe("ok");
    // Only who knows a sign-in's state ends it.
    const unknown = new URLSearchParams({ code: "code", iss: PDS, state: "unknown" });
    expect(await api.finish(unknown, "other", nonce)).toBe("expired");
    expect(await api.finish(waiting, "second")).toBe("signed in");
  });
});

describe("a sign-in that is not stored leaves the old one working", () => {
  test("the write fails before it reaches Postgres", async () => {
    const api = await signedIn();
    const failing = await replica(() => Promise.reject(new Error("connection closed")));
    expect(await failing.finish(await failing.start(), "second")).toBe("failed");
    expect(failing.met.writes).toBe(1);
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first"]);
    expect(live(2)).toEqual(["1"]);
  });

  test("the write lands and its answer is lost: the new one is in place", async () => {
    const api = await signedIn();
    const deaf = await replica(async (send) => {
      await send();
      throw new Error("connection closed");
    });
    expect(await deaf.finish(await deaf.start(), "second")).toBe("signed in");
    expect(deaf.met.writes).toBe(1);
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "second"]);
    expect(live(2)).toEqual(["2"]);
  });

  test("the process is gone right after the server gave the new one", async () => {
    const api = await signedIn();
    const given = Promise.withResolvers<void>();
    const dead = await replica();
    const answer = await dead.start();
    server.granted = () => {
      given.resolve();
      return new Promise(() => {});
    };
    void dead.finish(answer, "second");
    await given.promise;
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first"]);
    server.granted = async () => {};
    expect(await api.finish(await api.start(), "third")).toBe("signed in");
    expect(await api.works()).toBe("ok");
  });

  test("the process is gone as it stores the new one: its lock goes with it, and its lease runs out", async () => {
    const api = await signedIn();
    const reached = Promise.withResolvers<void>();
    const dead = await replica(() => {
      reached.resolve();
      return new Promise(() => {});
    });
    void dead.finish(await dead.start(), "second").catch(() => undefined);
    await reached.promise;
    await gone();
    expect(await api.works()).toBe("ok");
    // The one it had just made, whose token reached nobody.
    expect(await sessions()).toEqual(["first", "second"]);
    expect(await api.finish(await api.start(), "third")).toBe("signed in");
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "second", "third"]);
  });
});

/** Stops a process at a write: `reached` once it is about to send it (`before`) or has it done (`after`), for good. */
function dies(at: "before" | "after") {
  const reached = Promise.withResolvers<void>();
  const write: Write = async (send) => {
    if (at === "after") await send();
    reached.resolve();
    return new Promise(() => {});
  };
  return { write, reached: reached.promise };
}
/** The process that stopped is gone: its connections go, and its leases run out. */
const gone = async () => {
  // Other test files run on this Postgres server, each in a database of its own.
  await sql(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND pid <> pg_backend_pid()
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
  await sql(END_LEASES);
};

describe("a sign-in that gives no session leaves the old one working", () => {
  test("the session is not stored", async () => {
    const api = await signedIn();
    const refused = api.finish(await api.start(), "second", NONCE, () => Promise.reject(new Error("no session")));
    expect(await refused.catch(() => "failed")).toBe("failed");
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first"]);
    expect(live(2)).toEqual(["1"]);
  });

  test.each(["before", "after"] as const)("the process is gone %s its session is stored", async (at) => {
    const api = await signedIn();
    const [dead, death] = [await replica(), dies(at)];
    void dead.finish(await dead.start(), "second", NONCE, death.write).catch(() => undefined);
    await death.reached;
    await gone();
    expect(await api.works()).toBe("ok");
    expect(live(1)).toEqual(["1"]);
    // One it made is left over: its token reached nobody.
    const left = at === "after" ? ["first", "second"] : ["first"];
    expect(await sessions()).toEqual(left);
    expect(await api.finish(await api.start(), "third")).toBe("signed in");
    expect(await sessions()).toEqual([...left, "third"]);
    expect(await api.works()).toBe("ok");
  });

  test("the old one cannot be read for a moment: it is not overwritten", async () => {
    const api = await signedIn();
    let down = true;
    const failing = await replica(undefined, (send) =>
      down ? Promise.reject(new Error("connection closed")) : send(),
    );
    expect(await failing.finish(await failing.start(), "second")).toBe("failed");
    expect(failing.met.writes).toBe(0);
    expect(failing.met.reads).toBeGreaterThan(0);
    down = false;
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first"]);
    expect(live(2)).toEqual(["1"]);
  });
});

describe("an old grant that does not open keeps nobody out", () => {
  test.each([
    ["a missing key", "k2", 8],
    ["a wrong key", "k1", 8],
  ])(
    "with %s: the sign-in goes on, no session goes, and the old one is ended once it opens",
    async (_name, kid, fill) => {
      const api = await signedIn();
      const other = await replica(undefined, undefined, sealerWith(kid, fill));
      expect(await other.finish(await other.start(), "second")).toBe("signed in");
      expect(await other.works()).toBe("ok");
      expect(await sessions()).toEqual(["first", "second"]);
      expect(live(2)).toEqual(["1", "2"]);
      expect(await api.cleanUp()).toBe(1);
      expect(live(2)).toEqual(["2"]);
      expect(await other.works()).toBe("ok");
    },
  );
});

describe("a key change while two copies serve", () => {
  test("once both know both keys, each serves the member whoever of them signed in, and nothing is set aside", async () => {
    const [before, after] = [
      await replica(undefined, undefined, sealerWith("k1", 7, { k2: 8 })),
      await replica(undefined, undefined, sealerWith("k2", 8, { k1: 7 })),
    ];
    const setAside = () => sql("SELECT count(*) FROM app.replaced_grant");
    let round = 0;
    for (const copy of [before, after, before, after]) {
      round += 1;
      expect(await copy.finish(await copy.start(), `browser ${round}`)).toBe("signed in");
      expect([await before.works(), await after.works()]).toEqual(["ok", "ok"]);
      // The grant before it was opened by whichever copy came next, so it was ended there and then.
      expect([live(round), await setAside()]).toEqual([[String(round)], "0"]);
    }
  });
});

describe("the old grant is ended last", () => {
  const waiting = async () => Number(await sql("SELECT count(*) FROM app.replaced_grant"));

  test.each(["before", "after"] as const)("the process is gone %s it replaces the old one", async (at) => {
    const api = await signedIn();
    const death = dies(at);
    const dead = await replica(death.write);
    void dead.finish(await dead.start(), "second").catch(() => undefined);
    await death.reached;
    await gone();
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "second"]);
    expect(live(1)).toEqual(["1"]);
    expect(await waiting()).toBe(at === "after" ? 1 : 0);
    // Not before a sign-in still at work has had the time to do it itself.
    expect(await api.cleanUp(0)).toBe(0);
    expect(await api.cleanUp()).toBe(at === "after" ? 1 : 0);
    expect(live(1)).toEqual(at === "after" ? [] : ["1"]);
    expect(await waiting()).toBe(0);
    expect(await api.works()).toBe("ok");
  });

  test("the answer to the write is lost and nothing says whether it landed: neither is ended, and no session is given", async () => {
    const api = await signedIn();
    let down = false;
    const blind = await replica(
      async (send) => {
        await send();
        down = true;
        throw new Error("connection closed");
      },
      (send) => (down ? Promise.reject(new Error("connection closed")) : send()),
    );
    const before = blind.met.reads;
    expect(await blind.finish(await blind.start(), "second")).toBe("failed");
    expect(blind.met.writes).toBe(1);
    expect(blind.met.reads).toBeGreaterThan(before);
    expect(live(2)).toEqual(["1", "2"]);
    expect(await sessions()).toEqual(["first"]);
    expect(await api.works()).toBe("ok");
    expect(await api.cleanUp()).toBe(1);
    expect(live(2)).toEqual(["2"]);
    expect(await api.works()).toBe("ok");
  });

  test("the lock is lost before the write, and another sign-in came first: that one stays", async () => {
    const [slow, quick] = [await signedIn(), await replica()];
    const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const late = slow.finish(await slow.start(), "slow", NONCE, async (send) => {
      await send();
      reached.resolve();
      await go.promise;
    });
    await reached.promise;
    await gone();
    expect(await quick.finish(await quick.start(OTHER_NONCE), "quick", OTHER_NONCE)).toBe("signed in");
    go.resolve();
    expect(await late).toBe("failed");
    expect(await sessions()).toEqual(["first", "quick"]);
    expect(live(3)).toEqual(["3"]);
    expect(await quick.works()).toBe("ok");
  });

  test("a server that does not end it is asked again, for a week", async () => {
    const api = await signedIn();
    server.refuseRevoke = true;
    expect(await api.finish(await api.start(), "second")).toBe("signed in");
    expect(await waiting()).toBe(1);
    expect(await api.cleanUp()).toBe(0);
    expect(await waiting()).toBe(1);
    server.refuseRevoke = false;
    server.revoked.length = 0;
    expect(await api.cleanUp()).toBe(1);
    expect(live(2)).toEqual(["2"]);

    server.refuseRevoke = true;
    expect(await api.finish(await api.start(), "third")).toBe("signed in");
    expect(await api.cleanUp(8 * 24 * 60)).toBe(1);
    expect(await waiting()).toBe(0);
    expect(await api.works()).toBe("ok");
  });

  test("the last sign-out and an erasure take what is waiting with them, also when the server is away", async () => {
    const api = await signedIn();
    server.refuseRevoke = true;
    expect(await api.finish(await api.start(), "second")).toBe("signed in");
    expect(await waiting()).toBe(1);
    await api.end();
    expect(await waiting()).toBe(0);
    expect(await sql("SELECT count(*) FROM app.oauth_session")).toBe("0");
  });
});

describe("a first sign-in that fails leaves nothing", () => {
  test("the session is not stored", async () => {
    const api = await replica();
    expect(await api.finish(await api.start(), "first", NONCE, () => Promise.reject(new Error("no session")))).toBe(
      "failed",
    );
    expect(await api.works()).toBe("auth_dead");
    expect(live(1)).toEqual([]);
    expect(await api.finish(await api.start(), "second")).toBe("signed in");
    expect(await api.works()).toBe("ok");
  });

  test("the grant is not stored: its session is taken back", async () => {
    const made: string[][] = [];
    const api = await replica(async () => {
      made.push(await sessions());
      throw new Error("connection closed");
    });
    expect(await api.finish(await api.start(), "first")).toBe("failed");
    expect(made).toEqual([["first"]]);
    expect(await sessions()).toEqual([]);
    expect(live(1)).toEqual([]);
  });

  test("the process is gone before the grant is stored: its session does nothing at the PDS, and the next one signs in", async () => {
    const death = dies("before");
    const [dead, api] = [await replica(death.write), await replica()];
    void dead.finish(await dead.start(), "first").catch(() => undefined);
    await death.reached;
    await gone();
    expect(await api.works()).toBe("auth_dead");
    expect(await sessions()).toEqual(["first"]);
    expect(await api.finish(await api.start(), "second")).toBe("signed in");
    expect(await api.works()).toBe("ok");
  });
});

describe("an accepted sign-in", () => {
  test("takes the old one's place, and ends it at the server", async () => {
    const api = await signedIn();
    expect(await api.finish(await api.start(), "second")).toBe("signed in");
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "second"]);
    expect(live(2)).toEqual(["2"]);
  });

  test("the same answer twice at once, on two replicas: one signs in, the other is expired", async () => {
    const [one, two] = [await signedIn(), await replica()];
    for (let round = 2; round < 12; round += 1) {
      const answer = await one.start();
      const ended = await Promise.all([one.finish(answer, `${round}-a`), two.finish(answer, `${round}-b`)]);
      expect(ended.sort()).toEqual(["expired", "signed in"]);
      expect(await one.works()).toBe("ok");
      expect(live(round)).toEqual([String(round)]);
    }
  });

  test("one that was given first but is stored last: both browsers stay signed in, on one grant", async () => {
    const [slow, quick] = [await signedIn(), await replica()];
    const [given, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const [early, late] = [await slow.start(), await quick.start(OTHER_NONCE)];
    server.granted = () => {
      server.granted = async () => {};
      given.resolve();
      return go.promise;
    };
    const first = slow.finish(early, "slow");
    await given.promise;
    expect(await quick.finish(late, "quick", OTHER_NONCE)).toBe("signed in");
    go.resolve();
    expect(await first).toBe("signed in");
    expect(await slow.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "quick", "slow"]);
    expect(live(3)).toEqual(["2"]);
  });

  test("two accounts, answers the other way round: each has its own", async () => {
    const [ann, bob] = [await replica(), await replica()];
    const [forAnn, forBob] = [await ann.start(NONCE, did), await bob.start(OTHER_NONCE, otherDid)];
    server.account = otherDid;
    expect(await bob.finish(forBob, "bob", OTHER_NONCE)).toBe("signed in");
    server.account = did;
    expect(await ann.finish(forAnn, "ann")).toBe("signed in");
    expect(await sessions(otherDid)).toEqual(["bob"]);
    // Ann's next one, late, comes from the browser that holds Bob's secret by now.
    expect(await ann.finish(await ann.start(NONCE, did), "ann", OTHER_NONCE)).toBe("state_mismatch");
    expect(await bob.works(otherDid)).toBe("ok");
    expect(await sessions(otherDid)).toEqual(["bob"]);
  });
});

describe("a grant an earlier release stored", () => {
  /** What that release wrote: a value only it reads, in the column only it reads. */
  const asBefore = () => sql("UPDATE app.oauth_session SET sealed = 's1.k1.x', jwe = NULL");
  const row = () => sql("SELECT sealed, jwe FROM app.oauth_session");

  test("the member is asked to sign in again; nothing of theirs is deleted", async () => {
    const api = await signedIn();
    await asBefore();
    expect(await api.works()).toBe("auth_dead");
    expect(await row()).toBe("s1.k1.x|null");
    expect(await sessions()).toEqual(["first"]);
    expect(server.revoked).toEqual([]);
  });

  test("a new sign-in takes its place, and the member's other browser works again", async () => {
    const api = await signedIn();
    await asBefore();
    expect(await api.finish(await api.start(), "second")).toBe("signed in");
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "second"]);
    // What it held is not known, so it is not ended at the server, and not kept to be ended later.
    expect(await sql("SELECT count(*) FROM app.replaced_grant")).toBe("0");
  });

  test("the last sign-out removes it", async () => {
    const api = await signedIn();
    await asBefore();
    await api.end();
    expect(await row()).toBe("");
  });
});
