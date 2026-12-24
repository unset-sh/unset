// A member who signs in on a second browser while the first one works, on a real PDS: both browsers stay signed in. Two
// API processes, which run the background jobs too, each with the wiring that ships, share the Postgres PGHOST names.
//   SPACES_PDS=http://127.0.0.1:2583 SPACES_HANDLE_DOMAIN=.test SPACES_OPEN_SIGN_UP=true \
//     bun test ./apps/api/src/wiring/second-sign-in.check.ts
// ROUNDS is the number of second sign-ins in the race. It fails, not skips, without the PDS.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { newAccount } from "../libs/atproto/accounts.check.ts";
import { agree, issuer, toPds } from "../libs/atproto/browser-sign-in.check.ts";
import { didDocument } from "../libs/atproto/identity.fake.ts";
import type { SavedSession } from "../libs/atproto/oauth/oauth-client.ts";
import type { PdsOperation } from "../libs/atproto/pds/repo-record.ts";
import { createAuthDatabase } from "../libs/auth/index.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { signUp } from "../libs/postgres/test-account.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { createMemberGrants } from "./atproto-runtime.ts";
import { sealer, sessionsOver, signInOver, silent } from "./test-member-grants.ts";

const ROUNDS = Number(process.env.ROUNDS ?? 20);
const MEMBERS = 5;

let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
}, 60_000);
afterAll(() => postgres?.stop());

const members = new Map<string, unknown>();
const open: Pick<Pool, "close">[] = [];
afterEach(async () => {
  for (const pool of open.splice(0)) await pool.close();
});

/** An API process, for every member. */
async function startProcess() {
  const [pool, lockPool] = [
    await postgres.connectAs(database, "backend", 4),
    await postgres.connectAs(database, "backend", 4),
  ];
  open.push(pool, lockPool);
  /** Keeps the next call for a member on its way, its token already on it, until `deliver`. */
  let held: { sent: () => void; delivery: Promise<void> } | undefined;
  const grants = await createMemberGrants({
    pool,
    lockPool,
    userOf: () => Promise.resolve(null),
    sealer,
    log: silent,
    redirectUri: "http://127.0.0.1:8080/auth/callback",
    fetch: async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (held !== undefined && url.includes("/xrpc/")) {
        const here = held;
        held = undefined;
        here.sent();
        await here.delivery;
      }
      return toPds(input, init);
    },
    identityResolver: { resolve: (did) => Promise.resolve(members.get(did) as never) },
    knownPds: () => undefined,
  });
  return {
    ...grants,
    hold() {
      const [sent, delivery] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { sent: sent.resolve, delivery: delivery.promise };
      return { sent: sent.promise, deliver: () => delivery.resolve() };
    },
  };
}
type Process = Awaited<ReturnType<typeof startProcess>>;

/** A member with an account on the PDS. */
async function member() {
  const account = await newAccount();
  const { did, handle } = account;
  members.set(did, { did, handle, didDoc: didDocument(did, issuer, [handle]) });
  const sql = (text: string) => postgres.sql(database, text);
  const [userId] = await signUp(sql, did);
  const addBrowser = (browser: string, session: string = crypto.randomUUID()) =>
    sql(`INSERT INTO auth."session" (id, "expiresAt", token, "updatedAt", "userId", did, arrived)
      VALUES ('${session}', now() + interval '7 days', '${browser} ${did}', now(), '${userId}', '${did}', true)`);
  return {
    did,
    account,
    addBrowser,
    async signIn(on: Process, browser: string) {
      await signInOver(
        on,
        did,
        (url) => agree(account, url),
        (session) => addBrowser(browser, session),
      );
    },
    /** The browsers signed in as the member, oldest first. */
    async browsers() {
      const rows = await sql(
        `SELECT split_part(token, ' ', 1) FROM auth."session" WHERE did = '${did}' ORDER BY "createdAt"`,
      );
      return rows.split("\n").filter(Boolean);
    },
    call: (on: Process, op: PdsOperation<string>) => on.pdsCall(null, did, op, { idempotent: false }),
  };
}

const whoAmI: PdsOperation<string> = async (xrpc) => (await xrpc.com.atproto.server.getSession()).data.did;

/** Two requests on one session, with `between` them, as a save or a background job makes. */
const around =
  (between: () => Promise<unknown>): PdsOperation<string> =>
  async (xrpc, client) => {
    await whoAmI(xrpc, client);
    await between();
    return whoAmI(xrpc, client);
  };

const PAST = "2026-01-01T00:00:00.000Z";
const expired = (saved: SavedSession): SavedSession => ({
  ...saved,
  tokenSet: { ...saved.tokenSet, expires_at: PAST },
});

describe("a second sign-in", () => {
  for (const [where, processes] of [
    ["the API process that serves both", 1],
    ["another API process, for a job", 2],
  ] as const) {
    test(`leaves both browsers signed in when a call in ${where} began before it`, async () => {
      const m = await member();
      const api = await startProcess();
      const worker = processes === 1 ? api : await startProcess();
      await m.signIn(api, "first");
      expect(
        await m.call(
          worker,
          around(() => m.signIn(api, "second")),
        ),
      ).toEqual({ kind: "ok", value: m.did });
      expect(await m.browsers()).toEqual(["first", "second"]);
      expect((await m.call(api, whoAmI)).kind).toBe("ok");
    }, 60_000);
  }

  test("leaves both browsers signed in when the older call has to renew the new credentials", async () => {
    const m = await member();
    const [api, worker] = [await startProcess(), await startProcess()];
    await m.signIn(api, "first");
    const signInThenWait = async () => {
      await m.signIn(api, "second");
      const saved = await api.sessionStore.get(m.did);
      if (saved === undefined) throw new Error("no credentials are stored");
      await api.sessionStore.set(m.did, expired(saved));
    };
    expect((await m.call(worker, around(signInThenWait))).kind).toBe("ok");
    expect(await m.browsers()).toEqual(["first", "second"]);
    expect((await m.call(api, whoAmI)).kind).toBe("ok");
  }, 60_000);

  test("ends the older grant, so a request on its way is refused, and leaves both browsers signed in", async () => {
    const m = await member();
    const [api, worker] = [await startProcess(), await startProcess()];
    await m.signIn(api, "first");
    const held = worker.hold();
    const calling = m.call(worker, whoAmI);
    await held.sent;
    await m.signIn(api, "second");
    held.deliver();
    expect(await calling).toEqual({ kind: "transient", code: "pds_unavailable" });
    expect(await m.browsers()).toEqual(["first", "second"]);
    expect((await m.call(worker, whoAmI)).kind).toBe("ok");
  }, 60_000);

  // We hand in the access token alone (oauth-client.ts `endSaved`); the server deletes all it gave with it.
  test("ends the older grant's refresh token with it", async () => {
    const m = await member();
    const api = await startProcess();
    const inUse = async () => {
      const saved = await api.sessionStore.get(m.did);
      if (saved === undefined) throw new Error("no credentials are stored");
      return saved;
    };
    await m.signIn(api, "first");
    await api.sessionStore.set(m.did, expired(await inUse()));
    // It renews while it is in use, with the refresh token.
    expect((await m.call(api, whoAmI)).kind).toBe("ok");
    const older = await inUse();
    await m.signIn(api, "second");
    expect(await postgres.sql(database, `SELECT count(*) FROM app.replaced_grant WHERE did = '${m.did}'`)).toBe("0");
    await api.sessionStore.set(m.did, expired(older));
    expect(await m.call(api, whoAmI)).toEqual({ kind: "auth_dead" });
  }, 60_000);

  test("does not keep an older call going once its grant is revoked at the server", async () => {
    const m = await member();
    const [api, worker] = [await startProcess(), await startProcess()];
    await m.signIn(api, "first");
    const signInThenRevoke = async () => {
      await m.signIn(api, "second");
      const saved = await api.sessionStore.get(m.did);
      if (saved === undefined) throw new Error("no credentials are stored");
      await api.client.revoke(m.did);
      // As when the member withdraws the app's access on their own server: we still hold the credentials.
      await api.sessionStore.set(m.did, saved);
      await m.addBrowser("third");
    };
    expect(await m.call(worker, around(signInThenRevoke))).toEqual({ kind: "auth_dead" });
    // Only what needs their server has ended: each of them asks to reconnect.
    expect(await m.browsers()).toEqual(["first", "second", "third"]);
  }, 60_000);

  test("a grant the server ended leaves the browser signed in, and reconnecting keeps the same session", async () => {
    const m = await member();
    const api = await startProcess();
    const auth = createAuthDatabase({
      connection: await postgres.connectionAs(database, "backend_auth"),
      max: 4,
      connectTimeoutS: 5,
      log: silent,
    });
    open.push(auth);
    const sessions = sessionsOver(api, auth);
    // A browser of its own: the sign-ins of `signInOver` all come from one that has started none by name.
    const nonce = `${"B".repeat(42)}Q`;
    /** What the server sends the browser back with, once the member agreed. */
    const agreed = async (started: { ok: boolean; url?: string } | "no_session") => {
      if (started === "no_session" || started.url === undefined) throw new Error("not started");
      return String(await agree(m.account, new URL(started.url)));
    };
    const signedIn = await sessions.complete(
      await agreed(await sessions.start(m.did, nonce)),
      nonce,
      undefined,
      undefined,
    );
    if (!signedIn.ok) throw new Error(signedIn.reason);
    const token = signedIn.sessionToken;
    const headers = new Headers({ authorization: `Bearer ${token}`, "browser-nonce": nonce });
    const row = () =>
      postgres.sql(database, `SELECT id, token, "createdAt", "expiresAt" FROM auth."session" WHERE did = '${m.did}'`);
    const before = await row();
    expect(await m.call(api, whoAmI)).toEqual({ kind: "ok", value: m.did });

    const saved = await api.sessionStore.get(m.did);
    if (saved === undefined) throw new Error("no credentials are stored");
    await api.client.revoke(m.did);
    // As when the member withdraws the app's access on their own server: we still hold the credentials.
    await api.sessionStore.set(m.did, saved);
    expect((await m.call(api, whoAmI)).kind).toBe("auth_dead");
    expect((await sessions.current(headers))?.did).toBe(m.did);

    const query = await agreed(await sessions.reconnect(headers, nonce));
    expect(await sessions.complete(query, nonce, undefined, undefined, token)).toMatchObject({
      ok: true,
      sessionToken: token,
    });
    expect(await row()).toBe(before);
    expect(await m.call(api, whoAmI)).toEqual({ kind: "ok", value: m.did });
  }, 60_000);

  test(`loses no session in ${ROUNDS} of them while two processes call the PDS`, async () => {
    const [api, other, worker] = [await startProcess(), await startProcess(), await startProcess()];
    const lost: string[] = [];
    /** Answers about another member than the one the call was for. */
    const wrong: string[] = [];
    let signIns = 0;
    let calls = 0;
    const race = async () => {
      const m = await member();
      await m.signIn(api, "b0");
      let signedIn = 1;
      let racing = true;
      const work = async (on: Process) => {
        while (racing) {
          const answer = await m.call(
            on,
            around(() => Bun.sleep(20)),
          );
          if (answer.kind === "ok" && answer.value !== m.did) wrong.push(answer.value);
          calls += 1;
        }
      };
      const missing = async (when: string) => {
        const left = (await m.browsers()).length;
        if (left < signedIn) lost.push(`${signedIn - left} of ${signedIn} ${when}`);
        signedIn = left;
      };
      const working = [work(api), work(worker)];
      try {
        while (signIns < ROUNDS) {
          signIns += 1;
          const browser = `b${signIns}`;
          await m.signIn(other, browser);
          signedIn += 1;
          await Bun.sleep(150);
          await missing(`after sign-in ${browser}`);
        }
      } finally {
        racing = false;
        await Promise.all(working);
      }
      await missing("at the end");
    };
    await Promise.all(Array.from({ length: MEMBERS }, race));
    expect(calls).toBeGreaterThan(ROUNDS);
    expect(lost).toEqual([]);
    expect(wrong).toEqual([]);
  }, 600_000);
});
