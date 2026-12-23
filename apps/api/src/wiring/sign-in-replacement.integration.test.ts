// What a sign-in leaves behind for an account that already has one: a refused, failed or interrupted sign-in leaves the
// old one working, and an accepted one takes its place. Real Postgres, stores, locks and OAuth library, on two API
// replicas; the authorization server and the PDS are stand-ins.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createGrant, type FinishFailure } from "../libs/atproto/oauth/grant.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { did, identity, otherDid, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { END_LEASES } from "../libs/postgres/test-locks.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Did } from "../shared/identity/index.ts";
import { memberGrants, silent } from "./test-member-grants.ts";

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
  await sql(
    `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${"0".repeat(64)}@did.invalid', false)`,
  );
  server = standInServer();
});
afterEach(async () => {
  // At once: a process that is gone never answers what still waits.
  for (const pool of open.splice(0)) await pool.close({ timeout: 0 });
});

const sql = (text: string) => postgres.sql(database, text);
const sessions = async (of: Did = did) =>
  (await sql(`SELECT token FROM auth."session" WHERE did = '${of}' ORDER BY token`)).split("\n").filter(Boolean);

/** Stands before each write of a grant, the way a failing or dying Postgres connection would. */
type Write = (send: () => Promise<unknown>) => Promise<unknown>;

/** One API process. */
async function replica(write: Write = (send) => send()) {
  const [pool, lockPool, signInLockPool] = [
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
  ];
  open.push(pool, lockPool, signInLockPool);
  const watched = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => pool(strings, ...values), {
    unsafe: (text: string, params: unknown[]) =>
      /^\s*(insert|update).*oauth_session/is.test(text)
        ? write(async () => pool.unsafe(text, params))
        : pool.unsafe(text, params),
    options: pool.options,
  }) as unknown as Pool;
  const grants = await memberGrants({ pool: watched, lockPool, signInLockPool }, server);
  const grant = createGrant({ ...grants.signInParts, resolveHandle: identity.resolve, log: silent });
  /** The browser holding `nonce` asks for `account`: the answer its server will send it back with. */
  async function start(nonce = NONCE, account: Did = did): Promise<URLSearchParams> {
    const started = await grant.start(account, nonce, AbortSignal.timeout(5_000));
    if (!started.ok) throw new Error(started.reason);
    return new URLSearchParams({ code: "code", iss: PDS, state: server.lastState });
  }
  return {
    start,
    /** The callback, up to the browser's session row, as the sign-in route runs one. */
    finish: (answer: URLSearchParams, browser: string, nonce = NONCE) =>
      grant.signingIn(async () => {
        const finished = await grant.finish(answer, nonce);
        if (!finished.ok) return finished.reason;
        await sql(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
          SELECT now() + interval '7 days', '${browser}', now(), id, '${finished.did}' FROM auth."user"`);
        return "signed in" as const;
      }),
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

  test("another browser: it changes nothing, and the one that started it can still finish", async () => {
    const api = await signedIn();
    const answer = await api.start();
    expect(await api.finish(answer, "other", OTHER_NONCE)).toBe("state_mismatch");
    expect(await sessions()).toEqual(["first"]);
    expect(await api.finish(answer, "second")).toBe("signed in");
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "second"]);
  });
});

describe("a sign-in that is not stored leaves the old one working", () => {
  test("the write fails before it reaches Postgres", async () => {
    const api = await signedIn();
    const failing = await replica(() => Promise.reject(new Error("connection closed")));
    expect(await failing.finish(await failing.start(), "second")).toBe("failed");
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
    await sql(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND pid <> pg_backend_pid()`);
    await sql(END_LEASES);
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first"]);
    expect(await api.finish(await api.start(), "third")).toBe("signed in");
    expect(await api.works()).toBe("ok");
    expect(await sessions()).toEqual(["first", "third"]);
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
    // Ann's late answer comes from the browser that holds Bob's secret by now.
    expect(await ann.finish(forAnn, "ann", OTHER_NONCE)).toBe("state_mismatch");
    expect(await sessions(otherDid)).toEqual(["bob"]);
    expect(await bob.works(otherDid)).toBe("ok");
    expect(await ann.finish(forAnn, "ann")).toBe("signed in");
    expect(await sessions(otherDid)).toEqual(["bob"]);
  });
});
