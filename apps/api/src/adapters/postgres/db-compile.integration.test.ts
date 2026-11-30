// `compile` in packages/db runs a Drizzle statement through Bun.sql's `unsafe`, so Drizzle's own driver decoding never
// sees the rows: what comes back is what Bun.sql decodes. These tests pin that for the timestamp columns the schema
// declares, against real Postgres as `backend` (drizzle-orm 1.0.0-rc.6 bun-sql/postgres/codecs.js: `timestamptz` as a
// string is an unsupported codec there, which is why the schema declares `date`).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { compile, createDb, oauthSession, oauthState, type Pool } from "@unset-sh/db";
import { eq } from "drizzle-orm";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

let postgres: TestPostgres;
let backend: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  backend = await postgres.connectAs(await postgres.migratedDatabase(), "backend");
});
afterAll(() => postgres.stop());

describe("compile", () => {
  test("writes_and_reads_a_timestamptz_as_the_instant_stored", async () => {
    const db = createDb(backend);
    const expiresAt = new Date("2026-11-30T12:00:00.123Z");
    await compile(backend, db.insert(oauthState).values({ key: "k", sealed: "s1.k1.x", expiresAt }));
    const rows = await compile<{ expires_at: Date }[]>(
      backend,
      db.select({ expiresAt: oauthState.expiresAt }).from(oauthState).where(eq(oauthState.key, "k")),
    );
    expect(rows[0]?.expires_at).toBeInstanceOf(Date);
    expect(rows[0]?.expires_at.toISOString()).toBe("2026-11-30T12:00:00.123Z");
  });

  test("returns_database_column_names_not_the_selected_keys", async () => {
    // The `T` of compile is the caller's claim, not a check: a selected key `clientKid` comes back as `client_kid`.
    // Callers select one-word columns, or type the snake_case name as here.
    const db = createDb(backend);
    const updatedAt = new Date("2026-11-30T12:00:00.000Z");
    await compile(
      backend,
      db
        .insert(oauthSession)
        .values({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", sealed: "s1.k1.x", clientKid: "A", updatedAt }),
    );
    const rows = await compile<Record<string, unknown>[]>(
      backend,
      db.select({ clientKid: oauthSession.clientKid, updatedAt: oauthSession.updatedAt }).from(oauthSession),
    );
    expect(rows[0]).toEqual({ client_kid: "A", updated_at: updatedAt });
  });
});
