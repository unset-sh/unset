// The expired-session sweep against the migrated database: grants with no live session are ended, a grant with one
// stays, and expired rows go.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { createPdsCall } from "../atproto/pds/pds-call.ts";
import { NetGuardError } from "../egress/index.ts";
import { grantsNotRefreshedSince, grantsOlderThan, grantTried, oauthSessionExists } from "../postgres/oauth-stores.ts";
import type { Pool } from "../postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createAuthDatabase } from "./database.ts";
import { createLiveSessions } from "./live-sessions.ts";
import type { LiveGrants } from "./grant-checks.ts";
import { createSessionSweep } from "./session-sweep.ts";
import { silent } from "../postgres/test-log.ts";

const lines: string[] = [];
const log = createLogger({
  service: "backend",
  commit: "0".repeat(40),
  env: "test",
  write: (line) => lines.push(line),
});
const noGrantsDue: LiveGrants = {
  notRefreshedSince: async () => [],
  olderThan: (ageS) => grantsOlderThan(backend, ageS),
  tried: (did) => grantTried(backend, did),
  check: async () => "live",
};
const GONE = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BACK = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let close: () => Promise<void>;
let authDatabase: ReturnType<typeof createAuthDatabase>;
let sweep: ReturnType<typeof createSessionSweep>;
let live: ReturnType<typeof createLiveSessions>;
const ended: { did: Did; remaining: number }[] = [];
const admin = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 1);
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
  close = authDatabase.close;
  live = createLiveSessions(authDatabase);
  // The real endIfLast ends the grant by deleting the token set.
  sweep = createSessionSweep(
    authDatabase,
    {
      async endIfLast(did, remaining) {
        const count = await remaining();
        ended.push({ did, remaining: count });
        if (count === 0) await admin(`DELETE FROM app.oauth_session WHERE did = '${did}'`);
      },
    },
    noGrantsDue,
    log,
  );
});

afterAll(async () => {
  await close?.();
  await backend?.close();
  await postgres?.stop();
});

beforeEach(async () => {
  await postgres.empty(database);
  ended.length = 0;
  await admin(
    `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${"0".repeat(64)}@did.invalid', false)`,
  );
  for (const did of [GONE, BACK]) {
    await admin(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
      VALUES ('${did}', 's1.k1.x', 'k1', now() - interval '2 hours')`);
  }
  const row = (token: string, did: string, expires: string) =>
    admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
      SELECT ${expires}, '${token}', now(), id, '${did}' FROM auth."user"`);
  await row("gone-1", GONE, "now() - interval '2 days'");
  await row("gone-2", GONE, "now() - interval '1 day'");
  await row("back-old", BACK, "now() - interval '1 day'");
  await row("back-live", BACK, "now() + interval '1 day'");
});

test("a member's live sessions are the ones not yet expired (the chat door's lookups check against them)", async () => {
  const liveId = (await admin(`SELECT id FROM auth."session" WHERE token = 'back-live'`)).trim();
  expect((await live(BACK as Did)).map((row) => row.id)).toEqual([liveId]);
  expect(await live(GONE as Did)).toEqual([]);
});

test("a run cut short still deletes expired rows, and the next run ends the grant they leave", async () => {
  expect(await sweep({ signal: AbortSignal.abort() })).toBe(3);
  expect(ended).toEqual([]);
  expect(await admin(`SELECT token FROM auth."session"`)).toBe("back-live");
  await sweep();
  expect(ended).toEqual([{ did: GONE as Did, remaining: 0 }]);
});

/** `count` more accounts whose grant nobody is signed in on, last stored two hours ago. */
async function unusedGrants(count: number, prefix: string): Promise<string[]> {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const dids = Array.from(
    { length: count },
    (_, n) => `did:plc:${prefix.repeat(22)}${letters[Math.floor(n / 26)]}${letters[n % 26]}`,
  );
  await admin(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
    SELECT did, 's1.k1.x', 'k1', now() - interval '2 hours' FROM unnest('{${dids.join(",")}}'::text[]) AS did`);
  return dids;
}
/** A process just started, for which every server is away: its sweep, and whom it tried to end. */
function startedWhileAway() {
  const reached: string[] = [];
  const run = createSessionSweep(
    authDatabase,
    {
      async endIfLast(did) {
        reached.push(did);
        throw new Error("server away");
      },
    },
    noGrantsDue,
    log,
  );
  return { run, reached };
}

test("grants past one run's share are reached by the next, though the first ones keep failing", async () => {
  const many = await unusedGrants(60, "m");
  const { run, reached } = startedWhileAway();
  await expect(run()).rejects.toThrow("50 grants not ended");
  await expect(run()).rejects.toThrow("50 grants not ended");
  expect([...new Set(reached)].sort()).toEqual([GONE, ...many].sort());
});

test("a process that restarts before each run goes on where the one before stopped", async () => {
  const many = await unusedGrants(60, "m");
  const reached = new Set<string>();
  for (let restart = 0; restart < 2; restart++) {
    const started = startedWhileAway();
    await expect(started.run()).rejects.toThrow("50 grants not ended");
    for (const did of started.reached) reached.add(did);
  }
  expect([...reached].sort()).toEqual([GONE, ...many].sort());
});

test("grants that keep failing get their turn again, though new ones keep coming", async () => {
  const old = await unusedGrants(10, "z");
  await expect(startedWhileAway().run()).rejects.toThrow("11 grants not ended");
  await admin(`UPDATE app.oauth_session SET tried_at = now() - interval '3 hours' WHERE tried_at IS NOT NULL`);
  await unusedGrants(60, "m");
  const { run, reached } = startedWhileAway();
  await expect(run()).rejects.toThrow("50 grants not ended");
  expect(reached.slice(0, 11).sort()).toEqual([GONE, ...old].sort());
});

test("a grant whose sessions all expired is ended, a live one stays, and expired rows go", async () => {
  // Three expired rows and one grant.
  expect(await sweep()).toBe(4);
  expect(ended).toEqual([{ did: GONE as Did, remaining: 0 }]);
  expect(await admin(`SELECT did FROM app.oauth_session`)).toBe(BACK);
  expect(await admin(`SELECT token FROM auth."session"`)).toBe("back-live");
  expect(await sweep()).toBe(0);
});

test("a grant no session was ever made for is ended once it is an hour old, unless a sign-in took it up", async () => {
  const [LEFT, FRESH] = ["did:plc:ffffffffffffffffffffffff", "did:plc:gggggggggggggggggggggggg"];
  await admin(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES
    ('${LEFT}', 's1.k1.x', 'k1', now() - interval '61 minutes'), ('${FRESH}', 's1.k1.x', 'k1', now())`);
  await sweep();
  expect(ended.map(({ did }) => did).sort()).toEqual([GONE, LEFT] as Did[]);
  expect(await admin(`SELECT did FROM app.oauth_session ORDER BY did`)).toBe([BACK, FRESH].join("\n"));
});

test("a grant that fails to end does not stop the others, and the run reports it", async () => {
  const [C, D] = ["did:plc:cccccccccccccccccccccccc", "did:plc:dddddddddddddddddddddddd"];
  for (const [token, did] of [
    ["c-1", C],
    ["d-1", D],
  ] as const) {
    await admin(
      `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
        VALUES ('${did}', 's1.k1.x', 'k1', now() - interval '2 hours')`,
    );
    await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
      SELECT now() - interval '1 day', '${token}', now(), id, '${did}' FROM auth."user"`);
  }
  const reached: string[] = [];
  const flaky = createSessionSweep(
    authDatabase,
    {
      async endIfLast(did) {
        reached.push(did);
        if (did === C) throw new Error("db hiccup");
      },
    },
    noGrantsDue,
    log,
  );
  await expect(flaky()).rejects.toThrow("1 grants not ended");
  expect(reached.sort()).toEqual([GONE, C, D]);
});

test("more grants that never end than a run takes keep no other waiting", async () => {
  const did = (kind: string, n: number) =>
    `did:plc:${kind}${String.fromCharCode(97 + (n % 26))}${"abc"[Math.floor(n / 26)]}${"2".repeat(21)}`;
  const never = Array.from({ length: 60 }, (_, n) => did("n", n));
  const [unnamed] = [did("u", 0)];
  await admin(`
    INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
      SELECT did, 's1.k1.x', 'k1', now() - interval '2 hours' FROM unnest(ARRAY['${[...never, unnamed].join("','")}']) AS did;
    INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
      SELECT now() - interval '1 day', 'old ' || did, now(), u.id, did
        FROM auth."user" u, unnest(ARRAY['${never.join("','")}']) AS did`);
  const reached = new Set<string>();
  const stuck = createSessionSweep(
    authDatabase,
    {
      async endIfLast(member) {
        reached.add(member);
        if (never.includes(member)) throw new Error("no answer");
      },
    },
    noGrantsDue,
    log,
  );
  // One is missed by chance in a sixth of the runs.
  for (let run = 0; run < 30 && !(reached.has(GONE) && reached.has(unnamed)); run += 1) await stuck().catch(() => 0);
  expect([reached.has(GONE), reached.has(unnamed)]).toEqual([true, true]);
});

test("more last sessions than a run takes: their grants come first, never more than its share, and the rest next", async () => {
  const [mine, others] = [await unusedGrants(60, "m"), await unusedGrants(10, "q")];
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
    SELECT now() - interval '1 day', 'old ' || did, now(), u.id, did
      FROM auth."user" u, unnest('{${mine.join(",")}}'::text[]) AS did`);
  const reached: string[] = [];
  const stop = new AbortController();
  /** Ends each grant; the first run is cut short after its 20th. */
  const run = createSessionSweep(
    authDatabase,
    {
      async endIfLast(did) {
        reached.push(did);
        await admin(`DELETE FROM app.oauth_session WHERE did = '${did}'`);
        if (reached.length === 20) stop.abort();
      },
    },
    noGrantsDue,
    log,
  );
  await run({ signal: stop.signal });
  expect(reached).toHaveLength(20);
  expect(reached.filter((did) => others.includes(did))).toEqual([]);
  await run();
  expect(reached).toHaveLength(70);
  await run();
  expect(reached.toSorted()).toEqual([GONE, ...mine, ...others].toSorted());
});

test("a run that finds more last sessions than its share ends no more than that", async () => {
  const mine = await unusedGrants(60, "m");
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
    SELECT now() - interval '1 day', 'old ' || did, now(), u.id, did
      FROM auth."user" u, unnest('{${mine.join(",")}}'::text[]) AS did`);
  const { run, reached } = startedWhileAway();
  await expect(run()).rejects.toThrow("50 grants not ended");
  expect(reached).toHaveLength(50);
});

test("the grants waiting longest have their turn, though every run finds more last sessions than its share", async () => {
  const waiting = [GONE, ...(await unusedGrants(14, "w"))];
  await admin("UPDATE app.oauth_session SET updated_at = now() - interval '3 days'");
  const { run, reached } = startedWhileAway();
  for (const prefix of ["m", "n"]) {
    const fresh = await unusedGrants(60, prefix);
    await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
      SELECT now() - interval '1 day', 'old ' || did, now(), u.id, did
        FROM auth."user" u, unnest('{${fresh.join(",")}}'::text[]) AS did`);
    await expect(run()).rejects.toThrow("50 grants not ended");
  }
  expect(waiting.filter((did) => !reached.includes(did))).toEqual([]);
});

test("a live session's sign-in address is cleared once it is 30 days old, and a younger one keeps its", async () => {
  const E = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
  await admin(
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${E}', 's1.k1.x', 'k1', now())`,
  );
  const row = (token: string, created: string) =>
    admin(`INSERT INTO auth."session" ("expiresAt", token, "createdAt", "updatedAt", "userId", did, "ipAddress", arrived)
      SELECT now() + interval '1 day', '${token}', ${created}, now(), id, '${E}', '192.0.2.7', true FROM auth."user"`);
  await row("e-old", "now() - interval '31 days'");
  await row("e-young", "now() - interval '29 days'");
  await sweep();
  expect(await admin(`SELECT token, "ipAddress" FROM auth."session" WHERE did = '${E}' ORDER BY token`)).toBe(
    "e-old|\ne-young|192.0.2.7",
  );
});

describe("a live session's grant is checked with its PDS once a day", () => {
  let grantsDatabase: string;
  let grantsAuth: ReturnType<typeof createAuthDatabase>;
  let backend: Pool;
  const restored: string[] = [];
  let restore: (did: string) => Promise<void> = async () => undefined;
  const sql = (text: string) => postgres.sql(grantsDatabase, text);
  const did = (n: number) =>
    `did:plc:${[...n.toString(32)]
      .map((digit) => "abcdefghijklmnopqrstuvwxyz234567"[parseInt(digit, 32)])
      .join("")
      .padStart(24, "g")}`;

  const grantSweep = () => {
    const { checkGrant } = createPdsCall({
      client: {
        async restore(sub) {
          restored.push(sub);
          await restore(sub);
          return { fetchHandler: async () => new Response() };
        },
      },
      attempt: (use) => use(),
      forgetGrant: async (member) => {
        await backend`DELETE FROM app.oauth_session WHERE did = ${member}`;
      },
      tokenSetRemains: (member) => oauthSessionExists(backend, member),
      log,
    });
    return createSessionSweep(
      grantsAuth,
      { endIfLast: async () => undefined },
      {
        notRefreshedSince: (dids, olderThanS, limit) => grantsNotRefreshedSince(backend, dids, olderThanS, limit),
        olderThan: async () => [],
        tried: (did) => grantTried(backend, did),
        check: checkGrant,
      },
      log,
    );
  };

  const member = async (id: string, refreshed: string, sessions = 1) => {
    await sql(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
      VALUES ('${id}', 's1.k1.x', 'k1', ${refreshed})`);
    for (let n = 0; n < sessions; n += 1) {
      await sql(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
        SELECT now() + interval '7 days', '${id}-${n}', now(), id, '${id}' FROM auth."user"`);
    }
  };
  const count = async (table: string, id: string) =>
    Number(await sql(`SELECT count(*) FROM ${table} WHERE did = '${id}'`));

  beforeAll(async () => {
    grantsDatabase = await postgres.migratedDatabase();
    grantsAuth = createAuthDatabase({
      connection: await postgres.connectionAs(grantsDatabase, "backend_auth"),
      max: 2,
      connectTimeoutS: 5,
      log: silent,
    });
    backend = await postgres.connectAs(grantsDatabase, "backend");
  });

  beforeEach(async () => {
    await postgres.empty(grantsDatabase);
    await sql(
      `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${"1".repeat(64)}@did.invalid', false)`,
    );
  });

  afterAll(async () => {
    await grantsAuth?.close();
    await backend?.close();
  });

  test("a grant whose refresh is refused goes at the next sweep, and its browsers stay signed in", async () => {
    const refusedDid = did(1);
    await member(refusedDid, "now() - interval '2 days'", 2);
    restored.length = 0;
    lines.length = 0;
    restore = async () => {
      throw Object.assign(new Error("refresh refused"), { error: "invalid_grant" });
    };
    await grantSweep()();
    expect(restored).toEqual([refusedDid]);
    expect(await count("app.oauth_session", refusedDid)).toBe(0);
    expect(await count(`auth."session"`, refusedDid)).toBe(2);
    const logged = lines.filter((line) => line.includes("session.grant_check"));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('"reason":"auth_dead"');
    expect(logged[0]).not.toContain(refusedDid);
  });

  test("a live grant keeps its sessions and its row", async () => {
    const liveDid = did(2);
    await member(liveDid, "now() - interval '2 days'");
    restored.length = 0;
    restore = async () => undefined;
    await grantSweep()();
    expect(restored).toEqual([liveDid]);
    expect(await count("app.oauth_session", liveDid)).toBe(1);
    expect(await count(`auth."session"`, liveDid)).toBe(1);
    await sql(`UPDATE app.oauth_session SET updated_at = now() WHERE did = '${liveDid}'`);
  });

  test("an unreachable PDS ends nothing", async () => {
    const downDid = did(3);
    await member(downDid, "now() - interval '2 days'");
    restored.length = 0;
    lines.length = 0;
    restore = async () => {
      throw new NetGuardError("egress.connect");
    };
    await grantSweep()();
    expect(restored).toEqual([downDid]);
    expect(await count("app.oauth_session", downDid)).toBe(1);
    expect(await count(`auth."session"`, downDid)).toBe(1);
    expect(lines.some((line) => line.includes("session.grant_check") && line.includes('"reason":"unavailable"'))).toBe(
      true,
    );
    await sql(`DELETE FROM app.oauth_session WHERE did = '${downDid}'`);
  });

  test("one run checks at most 50 DIDs and skips rows refreshed in the last 24 hours", async () => {
    const stale = Array.from({ length: 51 }, (_, n) => did(100 + n));
    for (const [n, id] of stale.entries()) await member(id, `now() - interval '2 days' - interval '${n} minutes'`);
    const fresh = did(200);
    await member(fresh, "now() - interval '23 hours'");
    const expiredOnly = did(201);
    await member(expiredOnly, "now() - interval '2 days'", 0);
    restored.length = 0;
    restore = async () => undefined;
    await grantSweep()();
    expect(restored).toHaveLength(50);
    expect(restored).toEqual(stale.slice(1).reverse());
    expect(restored).not.toContain(fresh);
    expect(restored).not.toContain(expiredOnly);
  });
});
