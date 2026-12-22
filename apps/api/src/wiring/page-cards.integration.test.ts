// Members saving their pages at once, through the pools and locks the API and the graph worker really build. A save
// holds the page's lock and, for each call to the member's PDS, takes the account's OAuth lock as well.
// Fails, never skips, without Postgres.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Did, parseDid } from "../domains/identity/index.ts";
import { createDatabase, type Database } from "../libs/postgres/create.ts";
import { createRequestLock } from "../libs/postgres/lock.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Logger } from "../shared/log/index.ts";
import { wirePageCards } from "./page-cards.ts";

const log: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => undefined };
const LOCK_POOL_MAX = 4;
const members = [..."abcdefghijkl"].map((name) => parseDid(`did:plc:${name.repeat(24)}`) as Did);

let postgres: TestPostgres;
let database: Database;

beforeAll(async () => {
  postgres = await startTestPostgres();
  const connection = await postgres.connectionAs(await postgres.migratedDatabase(), "backend");
  database = createDatabase({
    PG_HOST: connection.hostname,
    PG_PORT: connection.port,
    PG_DATABASE: connection.database,
    PG_USER: connection.username,
    PG_PASSWORD: { reveal: () => connection.password },
    PG_SSLMODE: "disable",
    PG_POOL_MAX: 2,
    LOCK_POOL_MAX,
    PG_CONNECT_TIMEOUT_S: 5,
  } as unknown as Parameters<typeof createDatabase>[0]);
});
afterAll(() => postgres.stop());

test("more members than there are lock connections save at once, and every save ends", async () => {
  const oauthLock = createRequestLock({ pool: database.lockPool, log });
  const { pageLease } = wirePageCards(
    { ...database, log, pdsCall: () => Promise.reject(new Error("not reached")), facts: {} } as never,
    { libraryImages: {}, privateImages: {} } as never,
  );
  let holding = 0;
  let allHold = () => {};
  const everyLockTaken = new Promise<void>((resolve) => {
    allHold = resolve;
  });
  const saves = members.map((did) =>
    pageLease.run(did, async () => {
      // Every save that can get a page lock has it before the first one asks for its OAuth lock.
      if (++holding >= LOCK_POOL_MAX) allHold();
      await everyLockTaken;
      return oauthLock(`@atproto-oauth-client-${did}`, () => did);
    }),
  );
  expect(await Promise.race([Promise.all(saves), Bun.sleep(5_000).then(() => "stuck")])).toEqual(members);
}, 15_000);
