// GET /users/:actor/chat-contact on real Postgres (as `backend`): any member whose chat is ready is found, whatever
// their page privacy or blocks; a DID nobody signed in with answers 404. Fails, never skips, without Postgres.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createChatAccountStore } from "../../adapters/postgres/chat-account-store.ts";
import type { Pool } from "../../adapters/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../../adapters/postgres/test-database.ts";
import { placeholderEmail } from "../../adapters/auth/atproto-plugin.ts";
import { createChatAccountMaker, newLocalpart } from "../../domains/chat/account.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { createChat } from "../../modules/chat/service.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps } from "./test-deps/index.ts";

const did = (letter: string) => parseDid(`did:plc:${letter.repeat(24)}`) as Did;
const CALLER = did("a");
/** A ready chat account behind an owner-only page: page privacy no longer hides it. */
const PRIVATE = did("b");
const UNKNOWN = did("c");
/** A ready chat account whose owner blocked the caller. */
const BLOCKER = did("d");
const READY = did("e");
/** Signed up where chat is configured, never opened chat. */
const NEW = did("f");
/** Signed in before chat was configured: a stored sign-in and no chat row. */
const OLD = did("g");

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let app: ReturnType<typeof internalApi>;
/** The same service where every member blocked the caller. */
let blockedEverywhere: ReturnType<typeof internalApi>;
const readyLocalpart = newLocalpart();

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");

  const accounts = createChatAccountStore(backend);
  for (const [member, localpart] of [
    [PRIVATE, newLocalpart()],
    [BLOCKER, newLocalpart()],
    [READY, readyLocalpart],
  ] as const) {
    await accounts.draw(member, localpart);
    await accounts.markReady(member);
  }
  // Sign-up as Better Auth writes it (atproto-plugin.ts createOAuthUser), then the chat row the API draws after it
  // where chat is configured (better-auth.ts drawChatAccount).
  const maker = createChatAccountMaker(accounts, { create: async () => true });
  await postgres.sql(
    database,
    `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${placeholderEmail(NEW)}', false) RETURNING id)
     INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${NEW}', 'atproto', id, now() FROM u`,
  );
  await maker.draw(NEW);
  // A member from before chat: only their stored OAuth grant.
  await postgres.sql(
    database,
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${OLD}', 's1.k1.x', 'k1', now())`,
  );
  await maker.sweep();

  const chat = createChat({
    viewerOf: async () => null,
    stepUp: async () => "no_session",
    accounts,
    count: async () => null,
  });
  const asCaller = (blocked: (me: Did, other: Did) => boolean) =>
    internalApi(
      testDeps({
        sessions: { current: async () => ({ did: CALLER, expiresAt: new Date() }) },
        graph: {
          ...testDeps().graph,
          safety: async (me, other) => ({ ok: true, value: { blocked: blocked(me, other), muted: false } }),
        },
        chat,
      }),
    );
  blockedEverywhere = asCaller((_, other) => other === CALLER);
  app = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: CALLER, expiresAt: new Date() }) },
      // Blocks live in each member's private space on their PDS; a stand-in for BLOCKER's block of CALLER.
      graph: {
        ...testDeps().graph,
        safety: async (me, other) => ({
          ok: true,
          value: { blocked: me === BLOCKER && other === CALLER, muted: false },
        }),
      },
      chat,
    }),
  );
});
afterAll(() => postgres.stop());
const accounts = () => createChatAccountStore(backend);

const lookup = async (member: Did, on = app) => {
  const response = await on.handle(new Request(`http://backend/users/${member}/chat-contact`));
  return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
};

describe("the chat contact lookup", () => {
  test("an unknown DID is not_found, and a member who blocked the caller is found as anyone is", async () => {
    expect(await lookup(UNKNOWN)).toEqual({
      status: 404,
      type: "application/problem+json",
      body: '{"type":"about:blank","title":"Not Found","status":404,"code":"not_found"}',
    });
    expect((await lookup(BLOCKER)).status).toBe(200);
  });

  test("a block never changes the answer, so a 404 never reveals one", async () => {
    for (const member of [BLOCKER, READY, PRIVATE, UNKNOWN, NEW, OLD]) {
      expect(await lookup(member, blockedEverywhere)).toEqual(await lookup(member));
    }
  });

  test("a member whose chat is ready is found, whatever their page privacy", async () => {
    const found = await lookup(READY);
    expect(found.type).toStartWith("application/json");
    expect(found).toMatchObject({ status: 200, body: JSON.stringify({ localpart: readyLocalpart }) });
    expect((await lookup(PRIVATE)).status).toBe(200);
  });

  test("a new member who never opened chat, and one from before chat, are found once the sweep has run", async () => {
    for (const member of [NEW, OLD]) {
      const found = await lookup(member);
      expect(found.status).toBe(200);
      expect(JSON.parse(found.body)).toEqual({ localpart: await accounts().readyLocalpart(member) });
    }
  });
});
