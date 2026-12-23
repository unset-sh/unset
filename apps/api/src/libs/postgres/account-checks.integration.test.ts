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
const standing = () => createAppviewIndex(backend).standing(DID);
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
