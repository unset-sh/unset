// What this server's tables say of an account (known-accounts.ts), against real Postgres as `backend`: signed in, signed
// out since, with chat alone, and one with nothing here but a profile in the index.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createKnownAccounts } from "./known-accounts.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
const [SIGNED_IN, SIGNED_OUT, IN_CHAT, INDEXED] = [did("a"), did("b"), did("c"), did("d")];
let postgres: TestPostgres;
let accounts: ReturnType<typeof createKnownAccounts>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  accounts = createKnownAccounts(await postgres.connectAs(database, "backend", 2));
  const account = (who: Did, letter: string) =>
    `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified")
       VALUES ('', repeat('${letter}', 64) || '@did.invalid', false) RETURNING id)
     INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
       SELECT '${who}', 'atproto', id, now() FROM u;`;
  await postgres.sql(
    database,
    `${account(SIGNED_IN, "a")} ${account(SIGNED_OUT, "b")}
     INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${SIGNED_IN}', 's1.k1.x', 'k1', now());
     INSERT INTO app.chat_account (did, localpart, state) VALUES ('${IN_CHAT}', '${"c".repeat(24)}', 'ready');
     INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
       VALUES ('${INDEXED}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}');`,
  );
});
afterAll(() => postgres.stop());

test.each([
  ["signed in", SIGNED_IN, true, true],
  ["signed out since", SIGNED_OUT, false, true],
  ["in chat alone", IN_CHAT, true, true],
  ["only in the index, by its profile", INDEXED, false, false],
] as const)("an account that is %s", async (_what, who, signedInOrInChat, knownHere) => {
  expect(await accounts.signedInOrInChat(who)).toBe(signedInOrInChat);
  expect(await accounts.knownHere(who)).toBe(knownHere);
});
