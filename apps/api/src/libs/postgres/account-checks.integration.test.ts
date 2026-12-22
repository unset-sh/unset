// Lifting an inactive account's restriction (account-checks.ts) against real Postgres, as `backend` beside the
// indexer: only the PDS's answer to a question asked of the status still stored lifts it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { checkAccounts } from "../../server/jobs/account-checks.ts";
import { createAccountChecks } from "./account-checks.ts";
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

const say = (active: boolean, status: string) =>
  createIndexWriter(indexer).apply({ id: 1, type: "identity", did: DID, handle: "a.test", active, status });
const row = async () =>
  (
    (await backend`
      SELECT active, status, check_due_at IS NOT NULL AS asked, check_attempts AS attempts
        FROM appview.account WHERE did = ${DID}`) as object[]
  )[0];
const pass = (ask: Parameters<typeof checkAccounts>[0]["ask"]) =>
  checkAccounts({ ...createAccountChecks(backend), ask });

describe("an account reported active again", () => {
  test("is shown once its PDS says so, and stays hidden when it says otherwise", async () => {
    await say(false, "suspended");
    expect(await pass(async () => ({ active: true }))).toEqual({ count: 0, failed: 0 });
    await say(true, "active");
    expect(await pass(async () => ({ active: false, status: "takendown" }))).toEqual({ count: 1, failed: 0 });
    expect(await row()).toEqual({ active: false, status: "takendown", asked: false, attempts: 0 });
    await say(true, "active");
    expect(await pass(async () => ({ active: true }))).toEqual({ count: 1, failed: 0 });
    expect(await row()).toEqual({ active: true, status: "active", asked: false, attempts: 0 });
  });

  test("stays hidden when a new restriction arrives while the PDS is being asked", async () => {
    await say(false, "suspended");
    await say(true, "active");
    await pass(async () => {
      await say(false, "takendown");
      return { active: true };
    });
    expect(await row()).toEqual({ active: false, status: "takendown", asked: false, attempts: 0 });
  });

  test("stays hidden and is asked again later while the PDS does not answer", async () => {
    await say(false, "suspended");
    await say(true, "active");
    for (const ask of [async () => undefined, () => Promise.reject(new Error("down"))])
      await postgres
        .sql(database, `UPDATE appview.account SET check_due_at = now()`)
        .then(async () => expect(await pass(ask)).toEqual({ count: 1, failed: 1 }));
    expect(await row()).toEqual({ active: false, status: "suspended", asked: true, attempts: 2 });
    expect(await pass(async () => ({ active: true }))).toEqual({ count: 0, failed: 0 });
  });

  test("two workers never ask about the same account at once", async () => {
    await say(false, "suspended");
    await say(true, "active");
    const checks = createAccountChecks(backend);
    const taken = await Promise.all([checks.take(10), checks.take(10)]);
    expect(taken.flat()).toHaveLength(1);
  });

  test("a sign-in has a hidden account asked about again, and leaves an active one alone", async () => {
    const checks = createAccountChecks(backend);
    await say(true, "active");
    await checks.request(DID);
    expect(await row()).toMatchObject({ active: true, asked: false });
    await say(false, "deactivated");
    await checks.request(DID);
    expect(await row()).toMatchObject({ active: false, asked: true });
  });
});
