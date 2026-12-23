// What ends a sign-in under way, asked of the API's own routes as web asks them: another start, a sign-out and an
// account's deletion. Real Better Auth, Postgres, stores, locks, erasure and OAuth library; the authorization server and
// the PDS are stand-ins.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "@unset-sh/db/migrate";
import { did as ann, otherDid as bob, PDS, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import { createPostgresAuthorizer } from "../libs/postgres/authorizer.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createServer } from "../serve.ts";
import type { Authorizer } from "../shared/authz/index.ts";
import type { Did } from "../shared/identity/index.ts";
import { AUTH_SECRET, startAccountApi } from "../wiring/test-account-api.ts";
import { silent } from "../wiring/test-member-grants.ts";
import { testDeps, WEB_ORIGIN } from "./test-deps/index.ts";

/** Two browsers' nonces. */
const [LAPTOP, PHONE] = [`${"A".repeat(42)}Q`, `${"B".repeat(42)}Q`];

let postgres: TestPostgres;
let database: string;
let server: ReturnType<typeof standInServer>;
let api: Awaited<ReturnType<typeof startAccountApi>>;
let app: ReturnType<typeof createServer>;

const sql = (text: string) => postgres.sql(database, text);
const count = async (from: string) => Number(await sql(`SELECT count(*) FROM ${from}`));

/** One API over `database`, with its own routes. */
async function start(authorizer: Pick<Authorizer, "may"> = { may: async () => "allow" }) {
  server = standInServer();
  api = await startAccountApi(postgres, database, undefined, server);
  const { sessions, accounts, passkeys } = api;
  // Who may do what is the authorizer's to decide (profile-permissions.integration.test.ts); here all may unless asked.
  const deps = testDeps({ authorizer });
  app = createServer({ ...deps, sessions, accounts, passkeys }, silent);
}

beforeAll(async () => {
  postgres = await startTestPostgres();
});
afterAll(() => postgres.stop());
afterEach(() => api.kill());

type Asked = { readonly body?: unknown; readonly token?: string; readonly headers?: Record<string, string> };
async function call(method: string, path: string, { body, token, headers = {} }: Asked = {}) {
  const response = await app.handle(
    new Request(`http://backend${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  return { status: response.status, answer: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown> };
}
/** Starts a sign-in of `did`, in a browser signed in with `token` if given; the query its server sends it back with. */
async function begin(nonce: string, did: Did = ann, token?: string): Promise<string> {
  const { status } = await call("POST", "/auth/sign-in/atproto", { body: { handle: did, nonce }, ...held(token) });
  expect(status).toBe(200);
  return String(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
}
/** What web sends along for a browser that is signed in. */
const held = (token: string | undefined) => (token === undefined ? {} : { token });
const comeBack = async (query: string, nonce: string) => {
  const { status, answer } = await call("POST", "/auth/sign-in/atproto/callback", { body: { query, nonce } });
  return { status, code: answer.code, token: String(answer.sessionToken) };
};
async function signIn(nonce: string, did?: Did): Promise<string> {
  const { status, token } = await comeBack(await begin(nonce, did), nonce);
  expect(status).toBe(200);
  return token;
}
const endSignIns = (nonce: string, token?: string, headers: Record<string, string> = {}) =>
  call("POST", "/auth/sign-in/atproto/end", { body: { nonce }, headers, ...held(token) });
const whoIs = async (token: string) => {
  const { status, answer } = await call("GET", "/me/session", { token });
  return status === 200 ? answer.did : status;
};

describe("a sign-in under way", () => {
  beforeAll(async () => {
    database = await postgres.migratedDatabase();
  });
  beforeEach(async () => {
    await postgres.empty(database);
    await signUp(sql, ann);
    await start();
  });

  test("is not ended with another browser's nonce, and is with its own, which leaves other devices signed in", async () => {
    const phone = await signIn(PHONE);
    const underWay = await begin(LAPTOP);
    expect((await endSignIns(PHONE, phone)).status).toBe(204);
    const laptop = await comeBack(underWay, LAPTOP);
    expect([laptop.status, await whoIs(laptop.token), await whoIs(phone)]).toEqual([200, ann, ann]);

    const next = await begin(LAPTOP, ann, laptop.token);
    expect((await endSignIns(LAPTOP, laptop.token)).status).toBe(204);
    expect(await comeBack(next, LAPTOP)).toMatchObject({ status: 400, code: "replaced" });
    expect([await whoIs(phone), await whoIs(laptop.token)]).toEqual([ann, ann]);
  });

  test("is not ended by a call from another site, which changes nothing", async () => {
    const phone = await signIn(PHONE);
    const underWay = await begin(LAPTOP);
    const rows = () => sql("SELECT identifier, value FROM auth.verification ORDER BY 1");
    const before = await rows();
    for (const origin of [{ origin: "https://elsewhere.example" }, {}]) {
      const refused = await endSignIns(LAPTOP, undefined, { cookie: "__Host-sid=x", ...origin });
      expect([refused.status, refused.answer.code]).toEqual([403, "untrusted_origin"]);
    }
    expect(await rows()).toBe(before);
    expect([(await comeBack(underWay, LAPTOP)).status, await whoIs(phone)]).toEqual([200, ann]);
    expect((await endSignIns(LAPTOP, undefined, { cookie: "__Host-sid=x", origin: WEB_ORIGIN })).status).toBe(204);
  });

  test("does not start when it comes late: the account that came in meanwhile stays, until it signs out", async () => {
    const laptop = await signIn(LAPTOP);
    expect(await whoIs(laptop)).toBe(ann);
    for (const [path, body] of [
      ["/auth/sign-in/atproto", { handle: ann, nonce: LAPTOP }],
      ["/auth/sign-up/atproto", { nonce: LAPTOP }],
    ] as const) {
      const late = await call("POST", path, { body });
      expect([late.status, late.answer.code]).toEqual([400, "already_signed_in"]);
    }
    expect(await whoIs(laptop)).toBe(ann);
    expect((await endSignIns(LAPTOP, laptop)).status).toBe(204);
    expect((await call("POST", "/auth/sign-out", { token: laptop })).status).toBe(204);
    expect(await whoIs(await signIn(LAPTOP))).toBe(ann);
  });

  test("signs nobody in once its browser signed out, and every other device stays signed in", async () => {
    const [phone, laptop] = [await signIn(PHONE), await signIn(LAPTOP)];
    const underWay = await begin(LAPTOP, ann, laptop);
    expect((await endSignIns(LAPTOP, laptop)).status).toBe(204);
    expect((await call("POST", "/auth/sign-out", { token: laptop })).status).toBe(204);
    expect(await comeBack(underWay, LAPTOP)).toMatchObject({ status: 400, code: "replaced" });
    expect([await whoIs(laptop), await whoIs(phone), await count('auth."session"')]).toEqual([401, ann, 1]);
  });

  test("makes no account and leaves no grant when it comes back after its member deleted theirs", async () => {
    const phone = await signIn(PHONE);
    const underWay = await begin(LAPTOP);
    expect((await call("DELETE", "/me/account", { token: phone })).status).toBe(204);
    expect(await comeBack(underWay, LAPTOP)).toMatchObject({ status: 400, code: "expired" });
    expect([
      await count("auth.account"),
      await count('auth."session"'),
      await count("app.oauth_session"),
      await count("app.replaced_grant"),
      await whoIs(phone),
    ]).toEqual([0, 0, 0, 0, 401]);
    // The grant it was given is ended as well, and one started since makes a new account.
    expect(server.revoked.map((each) => each.split("-")[1])).toEqual(["1", "2"]);
    expect(await whoIs(await signIn(LAPTOP))).toBe(ann);
  });
});

describe("reconnecting while the account is inactive", () => {
  const save = async (token: string) => {
    const answers: unknown[] = [];
    for (const [method, path, body] of [
      ["PATCH", "/me/profile", { displayName: "Ann", cid: "" }],
      ["PATCH", "/me/page/documents", { documents: [] }],
      ["POST", "/me/plugins/notes/invoke", { input: null, opened: "1/p.0" }],
      ["PUT", `/users/${bob}/follow`, undefined],
    ] as const) {
      const { status, answer } = await call(method, path, { token, body });
      answers.push(status === 403 ? answer.code : "let through");
    }
    return answers;
  };

  test("gives the grant back, and still nothing is published, no plugin runs and nobody is followed", async () => {
    database = await postgres.migratedDatabase();
    await signUp(sql, ann);
    const pool = await postgres.connectAs(database, "backend", 2);
    try {
      await start(createPostgresAuthorizer({ pool, log: silent }));
      const laptop = await signIn(LAPTOP);
      // What is behind these routes is not built here: getting past the refusal is all an active member shows.
      expect(await save(laptop)).toEqual(Array(4).fill("let through"));

      await sql(`INSERT INTO appview.account (did, active, status) VALUES ('${ann}', false, 'deactivated')`);
      await sql("DELETE FROM app.oauth_session");
      const refused = await save(laptop);
      expect(refused).toEqual(Array(4).fill("forbidden"));
      expect((await call("POST", "/me/reconnect", { token: laptop, body: { nonce: LAPTOP } })).status).toBe(200);
      const query = String(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
      const back = await call("POST", "/auth/sign-in/atproto/callback", {
        token: laptop,
        body: { query, nonce: LAPTOP },
      });
      expect([back.status, back.answer.sessionToken, await count("app.oauth_session")]).toEqual([200, laptop, 1]);
      expect(await save(laptop)).toEqual(refused);
    } finally {
      await pool.close();
    }
  });
});

describe("a database from before sign-ins had names, brought up to date", () => {
  /** The newest migration such a database has. */
  const NEWEST = "20261223174843_picture_hash_count";
  const migrateOn = async (): Promise<unknown> =>
    postgres.migrate({
      connection: {
        hostname: postgres.host,
        port: postgres.port,
        database,
        username: "migrator",
        password: postgres.migratorPassword,
        tls: false,
      },
      ...MIGRATIONS,
      log: { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} },
      retryDelaysMs: [],
    });

  test("keeps members signed in, finishes the deletion that waits, and ends the sign-ins under way", async () => {
    const older = mkdtempSync(join(tmpdir(), "unset-older-release-"));
    try {
      cpSync(MIGRATIONS.dir, older, { recursive: true });
      for (const name of readdirSync(older))
        if (/^\d{14}_/.test(name) && name > NEWEST) rmSync(join(older, name), { recursive: true });
      database = await postgres.migratedDatabase(older);
    } finally {
      rmSync(older, { recursive: true, force: true });
    }
    await signUp(sql, ann, bob);
    await sql(`UPDATE auth."user" SET "createdAt" = now() - interval '1 day'`);
    const nonce = createHmac("sha256", "browser").update("laptop").digest("base64url");
    await sql(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
        VALUES ('${ann}', 's1.k1.x', 'A', now()), ('${bob}', 's1.k1.x', 'A', now());
      INSERT INTO auth."session" (id, "expiresAt", token, "updatedAt", "userId", did)
        SELECT gen_random_uuid(), now() + interval '7 days', 'token-of-' || left("accountId", 9) || right("accountId", 1),
               now(), "userId", "accountId" FROM auth.account;
      INSERT INTO app.oauth_state (key, sealed, expires_at) VALUES ('under-way', 's1.k1.x', now() + interval '9 minutes');
      INSERT INTO app.erasure_pending (did, since, next_at, attempts) VALUES ('${bob}', now() - interval '1 minute', now(), 0)`);

    expect(await migrateOn()).toMatchObject({ ok: true });
    await start();

    const stored = `token-of-${ann.slice(0, 9)}${ann.slice(-1)}`;
    const anns = `${stored}.${createHmac("sha256", AUTH_SECRET).update(stored).digest("base64")}`;
    expect(await whoIs(anns)).toBe(ann);
    // One from before is not read, so none can bring back the account whose deletion waits.
    const late = String(new URLSearchParams({ code: "code", iss: PDS, state: "under-way" }));
    expect(await comeBack(late, nonce)).toMatchObject({ status: 400, code: "expired" });
    expect(await comeBack(await begin(nonce, ann), nonce)).toMatchObject({ status: 200 });

    expect(await api.finishDeletions()).toBe(1);
    expect(await count(`auth.account WHERE "accountId" = '${bob}'`)).toBe(0);
    expect(await count(`app.oauth_session WHERE did = '${bob}'`)).toBe(0);
    expect(await whoIs(anns)).toBe(ann);
  });
});
