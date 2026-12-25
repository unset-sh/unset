// Readiness on the real pools, through the real handler: a pool with no free connection, and an answer the network
// lost, make the API unready only as long as they last.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createAuthDatabase } from "../libs/auth/index.ts";
import { createPool, ping } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { Relay } from "../libs/valkey/test-relay.ts";
import { createServer } from "../serve.ts";
import { createReadiness } from "../shared/http/health/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { testDeps } from "./test-deps/index.ts";

const log = createLogger({ service: "test", commit: "0".repeat(40), env: "test", write: () => {} });
const valkey = { ready: async () => true };
let postgres: TestPostgres;
let database: string;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
}, 60_000);
afterAll(() => postgres?.stop());

/** Two connections for each login, through a relay each, and what GET /health answers. */
async function started(joinedForMs?: number) {
  const relays = {
    db: new Relay(`redis://${postgres.host}:${postgres.port}`),
    authDatabase: new Relay(`redis://${postgres.host}:${postgres.port}`),
  };
  for (const relay of Object.values(relays)) await relay.up();
  const through = async (relay: Relay, role: "backend" | "backend_auth") => ({
    ...(await postgres.connectionAs(database, role)),
    hostname: "127.0.0.1",
    port: Number(new URL(relay.url).port),
  });
  const options = { max: 2, connectTimeoutS: 5, log: silent };
  const pool = createPool({ connection: await through(relays.db, "backend"), service: "test", ...options });
  const auth = createAuthDatabase({ connection: await through(relays.authDatabase, "backend_auth"), ...options });
  const db = { ready: () => ping(pool).then(() => true) };
  const { ready } = createReadiness({ db, authDatabase: auth, valkey }, 300, joinedForMs);
  const app = createServer(testDeps({ ready }), log);
  return {
    relays,
    pool,
    health: async () => (await app.handle(new Request("http://backend/health"))).status,
    close: async () => {
      for (const relay of Object.values(relays)) await relay.down();
      await Promise.allSettled([pool.close({ timeout: 0 }), auth.close()]);
    },
  };
}

test("while others hold every connection it is not ready, and is once one is free", async () => {
  const { pool, health, close } = await started();
  expect(await health()).toBe(200);
  const held = await Promise.all([pool.reserve(), pool.reserve()]);
  for (const _ of [1, 2, 3]) expect(await health()).toBe(503);
  void held[0].release();
  await Bun.sleep(50);
  expect(await health()).toBe(200);
  void held[1].release();
  await close();
});

test.each(["db", "authDatabase"] as const)(
  "an answer lost on the way to %s is waited for no longer than the limit",
  async (login) => {
    const { relays, health, close } = await started(1_500);
    expect(await health()).toBe(200);
    relays[login].mode = "deaf";
    expect(await health()).toBe(503);
    relays[login].mode = "open";
    // Joined still, though Postgres answers again.
    expect(await health()).toBe(503);
    await Bun.sleep(1_500);
    expect(await health()).toBe(200);
    await close();
  },
);
