// A member's PDS that cannot be reached at the moment their access token is renewed, with the wiring that ships: the
// OAuth library, the egress guard over TLS and the stores on a real Postgres. The library deletes a token set when a
// TypeError reaches it, and a lost connection is a TypeError in Bun. The library wraps the ones its fetch throws but not
// one from reading an answer, so a fetch that hands over an unread answer signs the member out here. Only the PDS and the
// lookup of its address are stand-ins.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { text } from "node:stream/consumers";
import { did, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { libraryFetch } from "../libs/egress/index.ts";
import { type FakeServer, type Handler, httpsServer, testCertificate } from "../libs/egress/remote.fake.ts";
import { createNetGuardWith } from "../libs/egress/request.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { memberGrants } from "./test-member-grants.ts";

type ServerAnswer = Parameters<Handler>[1];
const PAST = "2026-01-01T00:00:00.000Z";
const tls = testCertificate();

let postgres: TestPostgres;
let database: string;
let pds: FakeServer;
let server: ReturnType<typeof standInServer>;
/** What goes wrong on the way to the PDS while it is set. */
let outage: Outage | undefined;
/** Paths of the POSTs that reached the PDS during the outage. */
let posts: string[];
const open: Pool[] = [];

type Outage = {
  /** The path of the request it happens to. */
  readonly at: string;
  /** The lookup of the PDS's address. */
  readonly lookup?: () => Promise<never>;
  /** The port it is dialled on. */
  readonly port?: number;
  /** What the PDS does with a request instead of answering it. */
  readonly answer?: (res: ServerAnswer) => void;
  /** When our own deadline passes; ten seconds unless given. */
  readonly deadlineMs?: number;
};

async function relay(...[req, res]: Parameters<Handler>) {
  const body = await text(req);
  if (outage !== undefined && req.method === "POST") posts.push(req.url ?? "");
  if (outage?.answer !== undefined && outage.at === req.url) return outage.answer(res);
  const answered = await server.answer(
    new Request(new URL(req.url ?? "/", PDS).href, {
      method: req.method ?? "GET",
      headers: new Headers(req.headers as Record<string, string>),
      ...(body === "" ? {} : { body }),
    }),
  );
  res.writeHead(answered.status, Object.fromEntries(answered.headers));
  res.end(await answered.text());
}

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pds = await httpsServer(tls, (req, res) => void relay(req, res));
});
afterAll(async () => {
  await pds.close();
  await postgres.stop();
});
beforeEach(async () => {
  await postgres.empty(database);
  server = standInServer();
  outage = undefined;
  posts = [];
});
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
});

const guarded = (request: Request): Promise<Response> => {
  const broken = outage?.at === new URL(request.url).pathname ? outage : undefined;
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert },
    {
      lookup: () => broken?.lookup?.() ?? Promise.resolve([{ address: "93.184.215.14" }]),
      dial: () => "127.0.0.1",
      port: broken?.port ?? pds.port,
    },
  );
  const deadline = broken?.deadlineMs === undefined ? {} : { signal: AbortSignal.timeout(broken.deadlineMs) };
  return libraryFetch(guard)(request, deadline);
};

/** A signed-in member whose access token has run out, so that the next call renews it. */
async function memberToRenew() {
  const [pool, lockPool, signInLockPool] = [
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
    await postgres.connectAs(database, "backend", 2),
  ];
  open.push(pool, lockPool, signInLockPool);
  const grants = await memberGrants({ pool, lockPool, signInLockPool }, { answer: guarded });
  await grants.client.authorize(PDS, { scope: SCOPE });
  await grants.client.callback(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  const saved = await grants.sessionStore.get(did);
  if (saved === undefined) throw new Error("the sign-in stored nothing");
  await grants.sessionStore.set(did, { ...saved, tokenSet: { ...saved.tokenSet, expires_at: PAST } });
  return {
    callPds: () => grants.pdsCall(null, did, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true }),
    tokens: async () => (await grants.sessionStore.get(did))?.tokenSet.refresh_token,
  };
}

const head = { "content-type": "application/json", "content-length": "500" };
const partOf = (res: ServerAnswer) => res.writeHead(200, head).write('{"access_token":"at-1-1",');
/** The two requests of a renewal: where the server's token endpoint is, then the refresh token itself. */
const STEPS = ["/.well-known/oauth-authorization-server", "/oauth/token"];
const outages: readonly [what: string, outage: Omit<Outage, "at">, arrives: boolean][] = [
  ["its name does not resolve", { lookup: () => Promise.reject(new TypeError("getaddrinfo EAI_AGAIN")) }, false],
  ["it refuses the connection", { port: 1 }, false],
  ["it drops the connection before it answers", { answer: (res) => res.destroy() }, true],
  [
    "it drops the connection in the middle of its answer",
    {
      answer: (res) => {
        partOf(res);
        setTimeout(() => res.destroy(), 20);
      },
    },
    true,
  ],
  ["it never answers", { answer: () => undefined, deadlineMs: 200 }, true],
  ["it stops in the middle of its answer", { answer: (res) => void partOf(res), deadlineMs: 200 }, true],
];

for (const at of STEPS) {
  test.each(outages)(`a renewal keeps the member signed in when, at ${at}, %s`, async (_what, broken, arrives) => {
    const member = await memberToRenew();
    outage = { ...broken, at };
    expect(await member.callPds()).toEqual({ kind: "transient", code: "pds_unavailable", wroteNothing: "not_sent" });
    expect(await member.tokens()).toBe("rt-1-0");
    // A refresh token is spent by its first use, so it is never sent twice.
    expect(posts).toEqual(arrives && at === "/oauth/token" ? [at] : []);
    outage = undefined;
    expect((await member.callPds()).kind).toBe("ok");
    expect(await member.tokens()).toBe("rt-1-1");
  });
}
