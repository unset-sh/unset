// Two API replicas over one real Postgres, each with the wiring that ships, when one fails to use a member's old
// credentials while the member signs in again on the other. The failed replica is stopped right before a delete it is
// about to send, the new sign-in finishes, and the delete goes on. Only the authorization server, the PDS and the PLC
// directory are stand-ins; the OAuth library, the stores, the locks and the cascade to browser sessions are real.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { JoseKey } from "@atproto/jwk-jose";
import type { OAuthSession } from "@atproto/oauth-client";
import { createSealer, parseKeyring } from "@unset-sh/seal";
import { Secret } from "@unset-sh/server-kit";
import { createDidResolver, type Did, type IdentityNetwork } from "../domains/identity/index.ts";
import { createGrant } from "../libs/atproto/oauth/grant.ts";
import type { SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Logger } from "../shared/log/index.ts";
import { createMemberGrants } from "./atproto-runtime.ts";

const PDS = "https://pds-test.dev";
const PLC = new URL("https://plc.directory");
const PAST = "2026-01-01T00:00:00.000Z";
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const keyring = parseKeyring(JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
if (keyring === undefined) throw new Error("test keyring did not parse");
const sealer = createSealer(keyring);
const clientKey = await JoseKey.generate(["ES256"], "held");
const signingKeyset = new Secret(JSON.stringify({ keys: [clientKey.privateJwk] }));

let postgres: TestPostgres;
let database: string;
let did: Did;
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
  did = `did:plc:${"a".repeat(24)}` as Did;
  server = standInServer();
});
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
});

const sql = (text: string) => postgres.sql(database, text);
/** The browsers signed in as the member, oldest first. */
const browsers = async () =>
  (await sql(`SELECT token FROM auth."session" WHERE did = '${did}' ORDER BY "createdAt"`)).split("\n").filter(Boolean);

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The member's PDS and authorization server. Sign-in n is granted `at-n-0`; each refresh raises the last number. */
function standInServer() {
  let signIns = 0;
  const state = {
    lastState: "",
    refuseRefresh: false,
    /** Sign-ins whose access tokens the PDS answers with `invalid_token`. */
    refused: new Set<string>(),
    revoking: Promise.resolve(),
    /** Refresh and access tokens the authorization server was asked to revoke. */
    revoked: [] as string[],
    /** Runs once the server has spent a refresh token, before it answers with the new one. */
    refreshed: async () => {},
  };
  const tokens = (signIn: string, turn: number) =>
    json({
      access_token: `at-${signIn}-${turn}`,
      refresh_token: `rt-${signIn}-${turn}`,
      token_type: "DPoP",
      sub: did,
      expires_in: 3600,
      scope: SCOPE,
    });
  const metadata = {
    issuer: PDS,
    authorization_endpoint: `${PDS}/oauth/authorize`,
    token_endpoint: `${PDS}/oauth/token`,
    revocation_endpoint: `${PDS}/oauth/revoke`,
    pushed_authorization_request_endpoint: `${PDS}/oauth/par`,
    require_pushed_authorization_requests: true,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: ["ES256"],
    dpop_signing_alg_values_supported: ["ES256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ["atproto"],
  };
  const answer = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const body = request.method === "POST" ? new URLSearchParams(await request.text()) : new URLSearchParams();
    if (pathname === "/.well-known/oauth-protected-resource")
      return json({ resource: PDS, authorization_servers: [PDS] });
    if (pathname === "/.well-known/oauth-authorization-server") return json(metadata);
    if (pathname === "/oauth/par") {
      state.lastState = body.get("state") ?? "";
      return json({ request_uri: "urn:ietf:params:oauth:request_uri:req-1", expires_in: 299 }, 201);
    }
    if (pathname === "/oauth/token") {
      const spent = /^rt-(\d+)-(\d+)$/.exec(body.get("refresh_token") ?? "");
      if (spent === null) return tokens(String((signIns += 1)), 0);
      if (state.refuseRefresh) return json({ error: "invalid_grant" }, 400);
      await state.refreshed();
      return tokens(String(spent[1]), Number(spent[2]) + 1);
    }
    if (pathname === "/oauth/revoke") {
      state.revoked.push(body.get("token") ?? "");
      await state.revoking;
      return new Response(null, { status: 200 });
    }
    const signIn = /^DPoP at-(\d+)-/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    return state.refused.has(signIn)
      ? json({ error: "InvalidToken" }, 401, { "www-authenticate": 'DPoP error="invalid_token"' })
      : json({ did, handle: "alice.pds-test.dev", active: true });
  };
  return Object.assign(state, { answer });
}

const network: IdentityNetwork = {
  txt: async () => ({ kind: "records", records: [] }),
  get: async () => ({
    kind: "response",
    status: 200,
    body: new TextEncoder().encode(
      JSON.stringify({
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: did,
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
      }),
    ),
  }),
};

/** Stops a replica right before the `nth` DELETE it sends: `reached`, then `resume`, then `sent`. */
function pauseAt(nth: number) {
  const [reached, resumed, sent] = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ];
  let seen = 0;
  const wrap = (pool: Pool): Pool => {
    // The stores send Drizzle's compiled text through `unsafe` (packages/db `compile`).
    const unsafe = (text: string, params: unknown[]) => {
      if (!/^\s*delete/i.test(text) || (seen += 1) !== nth) return pool.unsafe(text, params);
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
};

function breakable(pool: Pool, broken: Broken, part: "store" | "lock"): Pool {
  const unlessBroken = <T>(send: () => T): T | Promise<never> => {
    const error = broken[part];
    delete broken[part];
    return error === undefined ? send() : Promise.reject(error);
  };
  return Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => pool(strings, ...values), {
    unsafe: (text: string, params: unknown[]) => {
      if (broken.writes === undefined || !/^\s*(insert|update)/i.test(text))
        return unlessBroken(() => pool.unsafe(text, params));
      const lost = () => Promise.reject(new Error("connection closed"));
      return broken.writes === "before" ? lost() : Promise.resolve(pool.unsafe(text, params)).then(lost);
    },
    begin: (work: Parameters<Pool["begin"]>[1]) => unlessBroken(() => pool.begin(work as never)),
    options: pool.options,
  }) as unknown as Pool;
}

async function replica(pause?: ReturnType<typeof pauseAt>, broken: Broken = {}) {
  const [pool, lockPool] = [
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
  ];
  open.push(pool, lockPool);
  const grants = await createMemberGrants({
    pool: breakable(pause === undefined ? pool : pause.wrap(pool), broken, "store"),
    lockPool: breakable(lockPool, broken, "lock"),
    groupLockPool: lockPool,
    sealer,
    log: silent,
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    fetch: (input, init) =>
      server.answer(input instanceof Request ? new Request(input, init) : new Request(String(input), init)),
    network,
    resolveDid: createDidResolver({ network, plcUrl: PLC, cacheTtlS: 60, cacheMax: 10 }),
  });
  return {
    ...grants,
    /** A whole sign-in, from the PDS's page to the browser's session row, as the sign-in route runs one. */
    async signIn(browser: string) {
      await grants.client.authorize(PDS, { scope: SCOPE });
      const callback = new URLSearchParams({ code: "code", iss: PDS, state: server.lastState });
      await grants.signInLock.during(async () => {
        await grants.client.callback(callback);
        await sql(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
          SELECT now() + interval '7 days', '${browser}', now(), id, '${did}' FROM auth."user"`);
      });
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
    test("are deleted with their browser sessions when nobody signs in again", async () => {
      const a = await replica();
      await a.signIn("old");
      await spoil(a);
      expect(await a.callPds()).toEqual({ kind: "auth_dead" });
      expect(await a.sessionStore.get(did)).toBeUndefined();
      expect(await browsers()).toEqual([]);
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
  expect(await failing).toEqual({ kind: "transient", code: "pds_unavailable" });
  expect(await browsers()).toEqual(["old", "new"]);
});

test("the chat key copy can still read which permissions the member's token holds", async () => {
  const a = await replica();
  await a.signIn("only");
  const read = await a.pdsCall(
    null,
    did,
    (agent) => (agent.sessionManager as unknown as OAuthSession).getTokenInfo(false),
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
    expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(await browsers()).toEqual(["only"]);
    expect((await a.callPds()).kind).toBe("ok");
  });
}

test("a sign-out's revoke that answers too late leaves the next sign-in alone", async () => {
  const pause = pauseAt(2);
  const [a, b] = [await replica(pause), await replica()];
  await b.signIn("old");
  const revoked = Promise.withResolvers<void>();
  server.revoking = revoked.promise;
  const grant = createGrant({
    client: a.client,
    dropTokenSet: (account) => a.sessionStore.del(account),
    scopes: a.signInLock,
    resolveHandle: async () => ({ status: "not_found" }),
    log: silent,
  });
  await grant.endIfLast(did, async () => 0, AbortSignal.timeout(300));
  expect(await browsers()).toEqual([]);
  server.revoking = Promise.resolve();
  await b.signIn("new");
  revoked.resolve();
  await pause.reached;
  pause.resume();
  await pause.sent;
  expect(await browsers()).toEqual(["new"]);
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
    expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable" });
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
      await sql(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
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
    const b = await whileWaiting((other) => other.signInLock.exclusive(did, () => other.signInLock.tokenSets.del(did)));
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
  expect(await a.callPds()).toEqual({ kind: "transient", code: "pds_unavailable" });
  expect(await browsers()).toEqual(["only"]);
  await restored(a, (saved) => ({ ...saved, dpopJwk: key }));
  expect((await a.callPds()).kind).toBe("ok");
});
