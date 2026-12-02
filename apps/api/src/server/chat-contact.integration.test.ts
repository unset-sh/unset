// GET /users/:actor/chat-contact on real Postgres (as `backend`) and a real OpenFGA store with packages/authz's model
// (FGA_URL, FGA_KEY). A private member, a DID nobody signed in with and a public member without chat answer the same
// bytes; only a member whose page the caller may read and whose chat is ready is found.
// A member who just signed up and never opened chat is found once the sweep has made their chat user, by the same rule.
// Fails, never skips, without either service.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Secret } from "@unset-sh/server-kit";
import { createOpenFgaAuthz } from "../adapters/openfga/index.ts";
import { createChatAccountStore } from "../adapters/postgres/chat-account-store.ts";
import type { Pool } from "../adapters/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../adapters/postgres/test-database.ts";
import { placeholderEmail } from "../adapters/auth/atproto-plugin.ts";
import { createChatAccountMaker, newLocalpart } from "../domains/chat/account.ts";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { createChat } from "../modules/chat/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { internalApi } from "./internal-api.ts";
import { testDeps } from "./test-deps.ts";

// A page for signed-in members only, so the authorizer decides (a public page would answer without it).
const NARROW_PAGE = {
  read: async () => ({
    ok: true as const,
    profile: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "m.test" },
    cards: [],
    visibility: "signed-in" as const,
  }),
};

const url = process.env.FGA_URL ?? "http://127.0.0.1:8080";
const key = process.env.FGA_KEY ?? "local-only-key";
const WRITE_MODEL = join(import.meta.dirname, "../../../../packages/authz/src/openfga/write-model.ts");

const did = (letter: string) => parseDid(`did:plc:${letter.repeat(24)}`) as Did;
const CALLER = did("a");
const PRIVATE = did("b");
const UNKNOWN = did("c");
const NO_CHAT = did("d");
const READY = did("e");
/** Signed up, never opened chat: one with a public page, one with a private page. */
const NEW_PUBLIC = did("f");
const NEW_PRIVATE = did("g");

let postgres: TestPostgres;
let database: string;
let backend: Pool;
let app: ReturnType<typeof internalApi>;
const readyLocalpart = newLocalpart();

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend");

  const created = await fetch(`${url}/stores`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ name: `chat-contact-test-${crypto.randomUUID()}` }),
  });
  const { id: storeId } = (await created.json()) as { id: string };
  const written = Bun.spawnSync(["bun", WRITE_MODEL], {
    env: { PATH: process.env.PATH ?? "", FGA_URL: url, FGA_STORE_ID: storeId, FGA_KEY: key },
  });
  if (written.exitCode !== 0) throw new Error(`write-model failed: ${written.stderr.toString()}`);
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
  const { authorizer, facts } = createOpenFgaAuthz({
    url,
    storeId,
    modelId: written.stdout.toString().trim(),
    key: new Secret(key),
    timeoutMs: 2_000,
    log,
  });

  const accounts = createChatAccountStore(backend);
  // The private member has a ready chat account; only their page's level hides it.
  for (const [member, visibility] of [
    [PRIVATE, "owner-only"],
    [NO_CHAT, "public"],
    [READY, "public"],
    [NEW_PUBLIC, "public"],
    [NEW_PRIVATE, "owner-only"],
  ] as const) {
    await facts.recordProfileOwner(member);
    await facts.recordProfileVisibility(member, visibility);
  }
  for (const [member, localpart] of [
    [PRIVATE, newLocalpart()],
    [READY, readyLocalpart],
  ] as const) {
    await accounts.draw(member, localpart);
    await accounts.markReady(member);
  }
  // Sign-up as Better Auth writes it (atproto-plugin.ts createOAuthUser), then the chat row the API draws after it
  // where chat is configured (better-auth.ts drawChatAccount), and the sweep, against a stand-in homeserver, makes it
  // ready.
  const maker = createChatAccountMaker(accounts, { create: async () => true });
  for (const member of [NEW_PUBLIC, NEW_PRIVATE]) {
    await postgres.sql(
      database,
      `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${placeholderEmail(member)}', false) RETURNING id)
       INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${member}', 'atproto', id, now() FROM u`,
    );
    await maker.draw(member);
  }
  await maker.sweep();

  const chat = createChat({
    viewerOf: async () => null,
    stepUp: async () => "no_session",
    accounts,
    count: async () => null,
  });
  app = internalApi(
    testDeps({
      sessions: { current: async () => ({ did: CALLER, expiresAt: new Date() }) },
      authorizer,
      chat,
      publicProfiles: NARROW_PAGE,
    }),
  );
});
afterAll(() => postgres.stop());
const accounts = () => createChatAccountStore(backend);

const lookup = async (member: Did) => {
  const response = await app.handle(new Request(`http://backend/users/${member}/chat-contact`));
  return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
};

describe("the chat contact lookup", () => {
  test("a private member, an unknown DID and a member without chat give byte-identical 404s", async () => {
    const [hidden, unknown, noChat] = [await lookup(PRIVATE), await lookup(UNKNOWN), await lookup(NO_CHAT)];
    expect(hidden).toEqual({
      status: 404,
      type: "application/problem+json",
      body: '{"type":"about:blank","title":"Not Found","status":404,"code":"not_found"}',
    });
    expect(unknown).toEqual(hidden);
    expect(noChat).toEqual(hidden);
  });

  test("a member whose page the caller may read and whose chat is ready is found", async () => {
    const found = await lookup(READY);
    expect(found.type).toStartWith("application/json");
    expect(found).toMatchObject({ status: 200, body: JSON.stringify({ localpart: readyLocalpart }) });
  });

  test("a new member who never opened chat is found, unless their page is private", async () => {
    const found = await lookup(NEW_PUBLIC);
    expect(found.status).toBe(200);
    expect(JSON.parse(found.body)).toEqual({ localpart: await accounts().readyLocalpart(NEW_PUBLIC) });
    expect(await lookup(NEW_PRIVATE)).toEqual(await lookup(UNKNOWN));
  });
});
