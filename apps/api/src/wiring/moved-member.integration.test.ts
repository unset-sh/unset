// The page and graph jobs for a member whose grant came to an end while nobody looked at them: they moved to another PDS
// while their old grant is still good, or their server refuses to renew it. The grants are the ones that ship
// (atproto-runtime.ts), over real Postgres, and only the job can find out. The two PDSs, their authorization servers and the PLC directory are stand-ins, and so is the queue,
// which runs what it is asked to at once.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { PAGE_COLLECTION } from "../shared/documents/visibility.ts";
import { world } from "../modules/graph/test-world.ts";
import { WHOLE_PAGE } from "../shared/documents/narrowing.ts";
import { didDocument, identityOver, plcAnswering, TEST_PLC } from "../libs/atproto/identity.fake.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { did, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { callsTo, startTestPds, type TestPds } from "../libs/atproto/test-pds.ts";
import { startTestMembers } from "../libs/auth/test-members.ts";
import { type FakeServer, httpsServer, testCertificate } from "../libs/egress/remote.fake.ts";
import { createNetGuardWith } from "../libs/egress/request.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createProfileLevels } from "../libs/postgres/authorizer.ts";
import { createGraphDue } from "../libs/postgres/graph-due.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Jobs } from "../libs/valkey/jobs.ts";
import { createLogger, type Logger } from "../shared/log/index.ts";
import { levelFacts } from "./authz.ts";
import { wireGraphJob } from "./graph-job.ts";
import { wirePageJob } from "./page-job.ts";
import { memberGrants, silent } from "./test-member-grants.ts";
import { wirePublicRepos } from "./public-repos.ts";

const NEW_PDS = "https://new-pds.dev";
const tls = testCertificate([new URL(NEW_PDS).hostname, new URL(PDS).hostname]);
const page = (visibility: string) => ({
  $type: PAGE_COLLECTION,
  createdAt: "2026-12-22T12:00:00.000Z",
  visibility,
});

let postgres: TestPostgres;
let database: string;
let signedIn: Awaited<ReturnType<typeof startTestMembers>>;
let old: TestPds;
/** The network, on which the new PDS answers, and to anyone. */
let network: FakeServer;
/** Whether the old one does too. Without that it is read with the grant alone. */
let oldIsPublic: boolean;
/** The level of the page at the new PDS; undefined while it does not answer. */
let atNewPds: string | undefined;
/** Where the PLC directory says the member is; undefined while it does not answer. */
let home: string | undefined;
/** Each write a PDS was sent, by its origin. */
let written: string[];
const open: Pool[] = [];
const sql = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  signedIn = await startTestMembers(postgres, database, "http://127.0.0.1:8080");
  network = await httpsServer(tls, (req, res) => {
    const asked = `https://${req.headers.host}${req.url}`;
    if (oldIsPublic && asked.startsWith(`${PDS}/xrpc/`)) {
      void loopbackFetch(`${old.url}${req.url}`).then(async (answer) => {
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(await answer.text());
      });
      return;
    }
    const found = atNewPds !== undefined && asked.startsWith(`${NEW_PDS}/xrpc/com.atproto.repo.getRecord?`);
    res.writeHead(found ? 200 : 503, { "content-type": "application/json" });
    const uri = `at://${did}/${PAGE_COLLECTION}/self`;
    res.end(JSON.stringify(found ? { uri, value: page(atNewPds ?? "") } : { error: "InternalServerError" }));
  });
}, 60_000);
afterAll(async () => {
  await signedIn?.close();
  await network?.close();
  await postgres?.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  old = await startTestPds();
  home = PDS;
  oldIsPublic = false;
  atNewPds = undefined;
  written = [];
});
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
  await old.stop();
});

const json = (body: unknown) => Response.json(body);

/** Runs each request for work at once, and waits for it. */
const atOnce: Jobs = {
  start: ({ run }) => ({ enqueue: async (id) => void (await run(id, new AbortController().signal)) }),
  exhausted: () => Promise.resolve(0),
  stopWork: () => Promise.resolve(),
  stop: () => Promise.resolve(),
};

/** The member signed in at the old PDS, where their page is public, in an API that has not looked at them since. */
async function signedInMember() {
  const [pool, lockPool, memberServerLockPool] = [
    await postgres.connectAs(database, "backend", 4),
    await postgres.connectAs(database, "backend", 4),
    await postgres.connectAs(database, "backend", 4),
  ];
  open.push(pool, lockPool, memberServerLockPool);
  const server = standInServer();
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/xrpc/")) {
      if (request.method === "POST") written.push(url.origin);
      // The member's grant is not one the new PDS gave.
      if (url.origin !== PDS) return new Response(null, { status: 401 });
      return loopbackFetch(`${old.url}${url.pathname}${url.search}`, {
        method: request.method,
        headers: { "content-type": "application/json", authorization: `Bearer ${did}` },
        ...(request.method === "POST" ? { body: await request.text() } : {}),
      });
    }
    if (url.origin === NEW_PDS && url.pathname === "/.well-known/oauth-protected-resource")
      return json({ resource: NEW_PDS, authorization_servers: [NEW_PDS] });
    if (url.origin === NEW_PDS && url.pathname === "/.well-known/oauth-authorization-server")
      return json(JSON.parse((await (await server.answer(request)).text()).replaceAll(PDS, NEW_PDS)));
    return server.answer(request);
  };
  let now = 0;
  const directory = plcAnswering(() => (home === undefined ? undefined : didDocument(did, home)));
  const identity = identityOver(
    {
      fetch: (input, init) =>
        home === undefined && new URL(input instanceof Request ? input.url : input).origin === TEST_PLC.origin
          ? Promise.resolve(new Response(null, { status: 503 }))
          : directory(input, init),
    },
    { now: () => now },
  );
  await signedIn.signIn(did);
  const grants = await memberGrants({ pool, lockPool }, { answer }, identity);
  /** The member agrees at their server, at the first sign-in and when they reconnect. */
  const connect = async () => {
    await grants.client.authorize(PDS, { scope: SCOPE });
    await grants.client.callback(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  };
  await connect();
  const repo = createCardRepo(callsTo(old.url, [{ did, bearer: `Bearer ${did}` }], silent));
  const head = await repo.latestCommit(did);
  if (!head.ok) throw new Error(head.failure);
  const saved = await repo.applyWrites(
    did,
    [
      {
        op: "create",
        collection: PAGE_COLLECTION,
        rkey: "self",
        record: page("public"),
      },
    ],
    head.cid,
  );
  if (!saved.ok) throw new Error(saved.failure);
  // What the sign-in learnt of the member is out of date by now.
  now = 24 * 60 * 60_000;
  return {
    pool,
    lockPool,
    memberServerLockPool,
    sessionStore: grants.sessionStore,
    identity,
    pdsCall: grants.pdsCall,
    server,
    connect,
  };
}
type SignedIn = Awaited<ReturnType<typeof signedInMember>>;

/** The member asked for a page for signed-in members alone; the page job has not carried it out yet. */
async function narrowing({ pool }: SignedIn) {
  await createPageNarrowings(pool).begin(did, {
    card: WHOLE_PAGE,
    level: "signed-in",
    ownLevel: null,
    withPage: false,
    sourceCid: null,
  });
  await createPageChanges(pool).enqueue(did);
  await sql("UPDATE appview.page_change SET due_at = now()");
}

async function runPageJob({ identity, ...stores }: SignedIn, log: Logger = silent) {
  const { pool } = stores;
  const levels = createProfileLevels(pool);
  const none = () => Promise.resolve({ ok: false, reason: "not_found" } as const);
  const job = wirePageJob(
    {
      log,
      ...stores,
      ...wirePublicRepos(
        createNetGuardWith(
          { internalHosts: [], allowLoopback: false, commit: "a".repeat(40), ca: tls.cert },
          {
            lookup: () => Promise.resolve([{ address: "93.184.215.14" }]),
            dial: () => "127.0.0.1",
            port: network.port,
          },
        ),
        identity,
      ),
      facts: levelFacts(levels),
      accountChecks: createAccountChecks(pool),
      memberUser: () => Promise.resolve(null),
    },
    { libraryImages: { read: none, readStored: none, readAvatar: none }, privateImages: { read: none } },
    atOnce,
  );
  await job.prompt(did);
}

const hold = () => sql(`SELECT state FROM app.page_narrowing WHERE did = '${did}' AND card = ''`);
const grant = () => sql(`SELECT count(*) FROM app.oauth_session WHERE did = '${did}'`);
const queued = (table: string) => sql(`SELECT count(*) FROM ${table} WHERE did = '${did}'`);

test("a change to fewer people is written to the PDS of a member who stayed, and its hold goes on to its end", async () => {
  const member = await signedInMember();
  await narrowing(member);
  await runPageJob(member);
  expect(written).toContain(PDS);
  expect(await hold()).toBe("finished");
  expect([await grant(), await queued("appview.page_change")]).toEqual(["1", "0"]);
});

test("one of a member who moved ends their session, keeps its hold and stays queued, with nothing written", async () => {
  const member = await signedInMember();
  await narrowing(member);
  home = NEW_PDS;
  await runPageJob(member);
  expect(written).toEqual([]);
  expect(await hold()).toBe("moving");
  expect([await grant(), await queued("appview.page_change")]).toEqual(["0", "1"]);
});

test("while nobody can say where the member is, nothing is written, and the session and the hold stay", async () => {
  const member = await signedInMember();
  await narrowing(member);
  home = undefined;
  await runPageJob(member);
  expect(written).toEqual([]);
  expect(await hold()).toBe("moving");
  expect([await grant(), await queued("appview.page_change")]).toEqual(["1", "1"]);
});

/** The browsers the member is signed in on. */
const browsers = () => sql(`SELECT count(*) FROM auth."session" WHERE did = '${did}' AND "expiresAt" > now()`);
/** The access token the member's grant came with has run out, so the next use of the grant asks their server. */
async function accessRunsOut({ sessionStore }: SignedIn) {
  const saved = await sessionStore.get(did);
  if (saved === undefined) throw new Error("no grant is stored");
  await sessionStore.set(did, { ...saved, tokenSet: { ...saved.tokenSet, expires_at: "2026-01-01T00:00:00.000Z" } });
}
/** One look of the page job at the member's page, and the events it logged. */
async function looked(member: SignedIn) {
  const lines: string[] = [];
  await sql("UPDATE appview.page_change SET due_at = now()");
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: (l) => lines.push(l) });
  await runPageJob(member, log);
  return lines.map((line) => (JSON.parse(line) as { event: string }).event);
}

test("a job that finds a grant its server no longer renews ends it alone, and its work waits for the reconnect", async () => {
  oldIsPublic = true;
  const member = await signedInMember();
  await narrowing(member);
  await accessRunsOut(member);
  member.server.refuseRefresh = true;
  await looked(member);
  expect([await grant(), await browsers()]).toEqual(["0", "1"]);
  // That try had begun with the grant it ended; the next one knows that there is none.
  expect(await looked(member)).toContain("page.sync_waits");
  expect(written).toEqual([]);
  expect([await hold(), await queued("appview.page_change"), await browsers()]).toEqual(["moving", "1", "1"]);

  member.server.refuseRefresh = false;
  await member.connect();
  expect(await looked(member)).toContain("page.sync_done");
  expect(written).toContain(PDS);
  expect([await hold(), await queued("appview.page_change"), await browsers()]).toEqual(["finished", "0", "1"]);
});

test("a job that finds the grant's server away keeps the grant, and finishes its work once the server is back", async () => {
  const member = await signedInMember();
  await narrowing(member);
  await accessRunsOut(member);
  const { answer } = member.server;
  member.server.answer = async (request) =>
    new URL(request.url).pathname === "/oauth/token" ? new Response(null, { status: 503 }) : answer(request);
  await looked(member);
  expect(written).toEqual([]);
  expect([await grant(), await hold(), await browsers()]).toEqual(["1", "moving", "1"]);

  member.server.answer = answer;
  expect(await looked(member)).toContain("page.sync_done");
  expect([await grant(), await hold(), await browsers()]).toEqual(["1", "finished", "1"]);
});

const level = () => sql(`SELECT visibility || ' ' || verified FROM app.profile_level WHERE did = '${did}'`);
/** Every page is queued once a day, and at each start. */
const look = async ({ pool }: SignedIn) => {
  await createPageChanges(pool).enqueue(did);
  await sql("UPDATE appview.page_change SET due_at = now()");
};

test("the page of a member who moved is as open as their new PDS says, though the old one still shows a wider one", async () => {
  const member = await signedInMember();
  await look(member);
  await runPageJob(member);
  expect(await level()).toBe("public true");
  home = NEW_PDS;
  atNewPds = "owner-only";
  await look(member);
  await runPageJob(member);
  expect(await level()).toBe("owner-only true");
  expect(await grant()).toBe("0");
  // That try had begun with the grant it ended; the next one knows that there is none.
  await look(member);
  await runPageJob(member);
  expect([await level(), await queued("appview.page_change")]).toEqual(["owner-only true", "0"]);
  expect(written).toEqual([]);
});

test("the old PDS's page opens nothing while the new one does not answer", async () => {
  const member = await signedInMember();
  await look(member);
  home = NEW_PDS;
  await runPageJob(member);
  expect(await level()).not.toBe("public true");
  expect(await queued("appview.page_change")).toBe("1");
});

test("a page for fewer people asked for before the move is held to, whatever either PDS says", async () => {
  const member = await signedInMember();
  await narrowing(member);
  home = NEW_PDS;
  atNewPds = "public";
  await runPageJob(member);
  expect(written).toEqual([]);
  expect(await level()).toBe("signed-in true");
  expect(await hold()).toBe("moving");
});

/** The graph job over spaces in memory, but for its first write, which takes the member's grant. */
async function runGraphJob({ pool, identity, pdsCall }: SignedIn) {
  const graphDue = createGraphDue(pool);
  await graphDue.changed(did);
  const { ports } = world();
  const { prompt } = wireGraphJob(
    {
      log: silent,
      pool,
      graphDue,
      notified: true,
      ports: () => ({
        ...ports,
        members: {
          ...ports.members,
          ensure: async (who) => {
            const follow = { repo: who, collection: "sh.unset.graph.follow", rkey: "a", record: {} };
            const sent = await pdsCall(null, who, (xrpc) => xrpc.com.atproto.repo.putRecord(follow), {
              idempotent: true,
            });
            return sent.kind === "ok" ? { ok: true, value: "" } : { ok: false, failure: "session_ended" };
          },
        },
      }),
      hold: (_who, work) => work(() => Promise.resolve(true)),
      memberUser: () => Promise.resolve(null),
      pdsOf: (who) => identity.pdsOf(who),
      checkSpaces: async () => true,
    },
    atOnce,
  );
  await prompt(did);
}

test("a visit to a member who moved ends their session and stays queued, with nothing written", async () => {
  const member = await signedInMember();
  home = NEW_PDS;
  await runGraphJob(member);
  expect(written).toEqual([]);
  expect([await grant(), await queued("app.graph_due")]).toEqual(["0", "1"]);
});

test("a visit is made again while nobody can say where the member is, with nothing written", async () => {
  const member = await signedInMember();
  home = undefined;
  await runGraphJob(member);
  expect(written).toEqual([]);
  expect([await grant(), await queued("app.graph_due")]).toEqual(["1", "1"]);
});
