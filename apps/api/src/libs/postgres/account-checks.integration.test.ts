// Lifting an inactive account's restriction (account-checks.ts) against real Postgres, as `backend` beside the
// indexer: only the PDS's answer to a question asked of the status still stored lifts it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { checkAccounts } from "../../modules/account/account-checks.ts";
import { createAccountChecks } from "./account-checks.ts";
import { createAppviewIndex } from "./appview-index.ts";
import { createIndexWriter } from "./appview-ingest.ts";
import type { Pool } from "./pool.ts";
import { startTestPostgres, type TestPostgres } from "./test-database.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
let postgres: TestPostgres;
let database: string;
let backend: Pool;
let indexer: Pool;

beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  backend = await postgres.connectAs(database, "backend", 2);
  indexer = await postgres.connectAs(database, "indexer", 2);
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

const say = async (active: boolean, status: string) =>
  (await createIndexWriter(indexer).takeTurn(async () => true)).apply({
    id: 1,
    type: "identity",
    did: DID,
    handle: "a.test",
    active,
    status,
  });
/** What every reader of the account goes by. */
const standing = () => createAppviewIndex(backend).standing(DID, true);
const pass = (ask: Parameters<typeof checkAccounts>[0]["ask"]) =>
  checkAccounts({ ...createAccountChecks(backend), ask });

describe("an account reported active again", () => {
  test("is shown once its PDS says so, and stays hidden when it says otherwise", async () => {
    await say(false, "suspended");
    expect(await pass(async () => ({ active: true }))).toEqual({
      count: 0,
      failed: 0,
    });
    await say(true, "active");
    expect(await pass(async () => ({ active: false, status: "takendown" }))).toEqual({ count: 1, failed: 0 });
    expect(await standing()).toBe("inactive");
    await say(true, "active");
    expect(await pass(async () => ({ active: true }))).toEqual({
      count: 1,
      failed: 0,
    });
    expect(await standing()).toBe("active");
  });

  test("stays hidden when a new restriction arrives while the PDS is being asked", async () => {
    await say(false, "suspended");
    await say(true, "active");
    await pass(async () => {
      await say(false, "takendown");
      return { active: true };
    });
    expect(await standing()).toBe("inactive");
  });

  test("stays hidden and is asked again later while the PDS does not answer", async () => {
    await say(false, "suspended");
    await say(true, "active");
    for (const ask of [async () => undefined, () => Promise.reject(new Error("down"))])
      await postgres
        .sql(database, `UPDATE appview.account SET check_due_at = now()`)
        .then(async () => expect(await pass(ask)).toEqual({ count: 1, failed: 1 }));
    expect(await standing()).toBe("inactive");
    expect(await pass(async () => ({ active: true }))).toEqual({
      count: 0,
      failed: 0,
    });
  });

  test("a worker that starts while its PDS is being asked does not ask too", async () => {
    await say(false, "suspended");
    await say(true, "active");
    let second: unknown;
    const first = await pass(async () => {
      second = await pass(async () => ({ active: true }));
      return undefined;
    });
    expect(first).toEqual({ count: 1, failed: 1 });
    expect(second).toEqual({ count: 0, failed: 0 });
    expect(await standing()).toBe("inactive");
  });

  test("a sign-in has a hidden account asked about again, and leaves an active one alone", async () => {
    const checks = createAccountChecks(backend);
    const suspended = async () => ({ active: false, status: "suspended" });
    await say(true, "active");
    await checks.request(DID);
    expect(await pass(suspended)).toEqual({ count: 0, failed: 0 });
    await say(false, "deactivated");
    await checks.request(DID);
    expect(await pass(async () => ({ active: true }))).toEqual({
      count: 1,
      failed: 0,
    });
    expect(await standing()).toBe("active");
  });
});

describe("a member's account", () => {
  const member = () =>
    postgres.sql(
      database,
      `WITH u AS (INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('', repeat('a', 64) || '@did.invalid', false) RETURNING id)
       INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt")
         SELECT '${DID}', 'atproto', id, now() FROM u`,
    );
  const passTime = () =>
    postgres.sql(database, `UPDATE appview.account SET check_due_at = check_due_at - interval '1 hour'`);
  const due = (table: string) =>
    postgres.sql(database, `SELECT count(*) FROM ${table} WHERE did = '${DID}' AND due_at <= now()`);

  test("held as active is asked about within an hour of each look, and is inactive once its PDS says so", async () => {
    const checks = createAccountChecks(backend);
    await member();
    await say(true, "active");
    await checks.sweep();
    await passTime();
    expect(await pass(async () => ({ active: true }))).toEqual({ count: 1, failed: 0 });
    expect(await standing()).toBe("active");
    await checks.sweep();
    await passTime();
    expect(await pass(async () => ({ active: false }))).toEqual({ count: 1, failed: 0 });
    expect(await standing()).toBe("inactive");
    expect(await postgres.sql(database, "SELECT status FROM appview.account")).toBe("inactive");
    // And back again, with no event and no sign-in.
    await checks.sweep();
    await passTime();
    await pass(async () => ({ active: true }));
    expect(await standing()).toBe("active");
  });

  test("stays as it is while its PDS does not answer, and is asked again", async () => {
    const checks = createAccountChecks(backend);
    await member();
    await say(true, "active");
    await checks.sweep();
    await passTime();
    expect(await pass(async () => undefined)).toEqual({ count: 1, failed: 1 });
    expect(await standing()).toBe("active");
    // The next look does not put off a question that waits already.
    await checks.sweep();
    await passTime();
    expect(await pass(async () => ({ active: false }))).toEqual({ count: 1, failed: 0 });
  });

  test("is asked about after one that is hidden, and nobody else's is", async () => {
    const checks = createAccountChecks(backend);
    await say(true, "active");
    await checks.sweep();
    await passTime();
    expect(await pass(async () => ({ active: false }))).toEqual({ count: 0, failed: 0 });
    await member();
    await checks.sweep();
    await postgres.sql(
      database,
      `UPDATE appview.account SET check_due_at = now() - interval '1 day';
       INSERT INTO appview.account (did, active, status, check_due_at) VALUES ('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb', false, 'deactivated', now())`,
    );
    expect((await checks.take(1)).map(({ did }): string => did)).toEqual(["did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"]);
    expect((await checks.take(1)).map(({ did }) => did)).toEqual([DID]);
  });

  test("active again has the member's page and follows looked at now; one that stays as it was has neither", async () => {
    const checks = createAccountChecks(backend);
    await member();
    await say(false, "deactivated");
    await checks.request(DID);
    await pass(async () => ({ active: false }));
    expect([await due("appview.page_change"), await due("app.graph_due")]).toEqual(["0", "0"]);
    // Waiting out tries that failed while the account was away.
    await postgres.sql(
      database,
      `INSERT INTO appview.page_change (did, due_at) VALUES ('${DID}', now() + interval '6 hours');
       INSERT INTO app.graph_due (did, due_at, attempts, place) VALUES ('${DID}', now() + interval '1 hour', 8, '|further')`,
    );
    await checks.request(DID);
    await pass(async () => ({ active: true }));
    expect([await due("appview.page_change"), await due("app.graph_due")]).toEqual(["1", "1"]);
    // The inbox is read from its start: notices passed over while the account was away are still in it.
    expect(await postgres.sql(database, "SELECT count(*) FROM app.graph_due WHERE place IS NULL")).toBe("1");
  });
});
