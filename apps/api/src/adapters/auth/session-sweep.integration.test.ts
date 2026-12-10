// The expired-session sweep against the migrated database: grants with no live session are ended, a grant with one
// stays, and expired rows go.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { startTestPostgres, type TestPostgres } from "../postgres/test-database.ts";
import { createAuthDatabase } from "./database.ts";
import { createLiveSessions } from "./live-sessions.ts";
import { createSessionSweep } from "./session-sweep.ts";

const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => undefined });
const GONE = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const BACK = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";

let postgres: TestPostgres;
let database: string;
let close: () => Promise<void>;
let authDatabase: ReturnType<typeof createAuthDatabase>;
let sweep: ReturnType<typeof createSessionSweep>;
let live: ReturnType<typeof createLiveSessions>;
const ended: { did: Did; remaining: number }[] = [];
const admin = (text: string) => postgres.sql(database, text);

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  authDatabase = createAuthDatabase({
    connection: await postgres.connectionAs(database, "backend_auth"),
    max: 2,
    connectTimeoutS: 5,
    log,
  });
  close = authDatabase.close;
  live = createLiveSessions(authDatabase);
  // The real endIfLast ends the grant by deleting the token set; the cascade (migration 0006) takes its sessions.
  sweep = createSessionSweep(authDatabase, {
    async endIfLast(did, remaining) {
      const count = await remaining();
      ended.push({ did, remaining: count });
      if (count === 0) await admin(`DELETE FROM app.oauth_session WHERE did = '${did}'`);
    },
  });
  await admin(
    `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', '${"0".repeat(64)}@did.invalid', false)`,
  );
  for (const did of [GONE, BACK]) {
    await admin(`INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at)
      VALUES ('${did}', 's1.k1.x', 'k1', now())`);
  }
  const row = (token: string, did: string, expires: string) =>
    admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
      SELECT ${expires}, '${token}', now(), id, '${did}' FROM auth."user"`);
  await row("gone-1", GONE, "now() - interval '2 days'");
  await row("gone-2", GONE, "now() - interval '1 day'");
  await row("back-old", BACK, "now() - interval '1 day'");
  await row("back-live", BACK, "now() + interval '1 day'");
});

afterAll(async () => {
  await close?.();
  await postgres?.stop();
});

test("a member's live sessions are the ones not yet expired (the chat door's lookups check against them)", async () => {
  const liveId = (await admin(`SELECT id FROM auth."session" WHERE token = 'back-live'`)).trim();
  expect((await live(BACK as Did)).map((row) => row.id)).toEqual([liveId]);
  expect(await live(GONE as Did)).toEqual([]);
});

test("a run cut short keeps the rows of every grant it did not end, so the next run still finds them", async () => {
  // Only back-old goes: BACK has a live session. GONE's rows stay, or its grant would never be ended.
  expect(await sweep({ signal: AbortSignal.abort() })).toBe(1);
  expect(ended).toEqual([]);
  expect(await admin(`SELECT count(*) FROM auth."session" WHERE did = '${GONE}'`)).toBe("2");
  await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
    SELECT now() - interval '1 day', 'back-old', now(), id, '${BACK}' FROM auth."user"`);
});

test("a grant whose sessions all expired is ended, a live one stays, and expired rows go", async () => {
  expect(await sweep()).toBe(2);
  expect(ended).toEqual([{ did: GONE as Did, remaining: 0 }]);
  expect(await admin(`SELECT did FROM app.oauth_session`)).toBe(BACK);
  expect(await admin(`SELECT token FROM auth."session"`)).toBe("back-live");
  expect(await sweep()).toBe(0);
});

test("a grant that fails to end does not stop the others, and the run reports it", async () => {
  const [C, D] = ["did:plc:cccccccccccccccccccccccc", "did:plc:dddddddddddddddddddddddd"];
  for (const [token, did] of [
    ["c-1", C],
    ["d-1", D],
  ] as const) {
    await admin(
      `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now())`,
    );
    await admin(`INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did)
      SELECT now() - interval '1 day', '${token}', now(), id, '${did}' FROM auth."user"`);
  }
  const reached: string[] = [];
  const flaky = createSessionSweep(authDatabase, {
    async endIfLast(did) {
      reached.push(did);
      if (did === C) throw new Error("db hiccup");
    },
  });
  await expect(flaky()).rejects.toThrow("1 grants not ended");
  expect(reached.sort()).toEqual([C, D]);
});

test("a live session's sign-in address is cleared once it is 30 days old, and a younger one keeps its", async () => {
  const E = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
  await admin(
    `INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${E}', 's1.k1.x', 'k1', now())`,
  );
  const row = (token: string, created: string) =>
    admin(`INSERT INTO auth."session" ("expiresAt", token, "createdAt", "updatedAt", "userId", did, "ipAddress")
      SELECT now() + interval '1 day', '${token}', ${created}, now(), id, '${E}', '192.0.2.7' FROM auth."user"`);
  await row("e-old", "now() - interval '31 days'");
  await row("e-young", "now() - interval '29 days'");
  await sweep();
  expect(await admin(`SELECT token, "ipAddress" FROM auth."session" WHERE did = '${E}' ORDER BY token`)).toBe(
    "e-old|\ne-young|192.0.2.7",
  );
});
