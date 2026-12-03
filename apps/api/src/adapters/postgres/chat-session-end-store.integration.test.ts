// The queue of ended sessions (chat-session-end-store.ts, migration 20261202171500_chat_session_end) against real
// Postgres, read and cleared as `backend`; the rows are put in as the superuser, standing in for the trigger.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createChatSessionEndStore } from "./chat-session-end-store.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let database: string;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 2);
});
afterAll(() => postgres.stop());

test("a stack without a door forgets only the ended sessions queued before the cutoff", async () => {
  const old = crypto.randomUUID();
  const recent = crypto.randomUUID();
  await postgres.sql(
    database,
    `INSERT INTO app.chat_session_end (session_id, queued_at) VALUES
       ('${old}', now() - interval '31 days'), ('${recent}', now() - interval '1 day')`,
  );
  const store = createChatSessionEndStore(backend);
  expect(await store.forgetBefore(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000))).toBe(1);
  expect(await store.pending(10)).toEqual([recent]);
});
