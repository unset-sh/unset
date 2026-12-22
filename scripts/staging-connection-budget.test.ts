// Staging's Postgres connection budget: every pool each service can open, from compose.coolify.yaml and each app's
// config defaults, must fit under max_connections with room for a second API during a rolling restart. A service that
// opens a new pool, or a new service on this Postgres, adds its line to POOLS.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { declarations, type Fields, type Schema } from "@unset-sh/server-kit";
import { backendConfig, indexerConfig } from "../apps/api/src/config.ts";
import { configSchema as chatDoorConfig } from "../apps/chat-door/src/config.ts";

type Service = { environment?: Record<string, string>; command?: string[] | string };
const compose = Bun.YAML.parse(
  await Bun.file(join(import.meta.dir, "..", "deploy", "environments", "staging", "compose.coolify.yaml")).text(),
) as {
  services: Record<string, Service>;
};

/** The value the service runs with: its compose environment, else the config's default. */
function setting<F extends Fields>(service: string, schema: Schema<F>, key: string): number {
  const set = compose.services[service]?.environment?.[key];
  const fallback = declarations(schema).find((declaration) => declaration.key === key)?.default;
  const value = Number(set ?? fallback);
  if (!Number.isInteger(value)) throw new Error(`${service} has no ${key}`);
  return value;
}

/** Most connections a process opens as `backend`: its main and lock pools and `others`, its pools of a fixed size. */
const asBackend = (service: string, others: number) =>
  setting(service, backendConfig, "PG_POOL_MAX") + setting(service, backendConfig, "LOCK_POOL_MAX") + others;
/** apps/api libs/postgres/create.ts: page 4, and graph, bookmark, group, plugin-install, erasure and deletion 2 each. */
const apiAsBackend = () => asBackend("api", 4 + 6 * 2);
/** apps/api graph-worker.ts: page 1 and graph 2. */
const workerAsBackend = () => asBackend("graph-worker", 1 + 2);

/** Most connections each service on the app Postgres can hold; `backend_auth` has its own pool, and other services one. */
const POOLS: Record<string, () => number> = {
  api: () => apiAsBackend() + setting("api", backendConfig, "PG_AUTH_POOL_MAX"),
  "graph-worker": () => workerAsBackend() + setting("graph-worker", backendConfig, "PG_AUTH_POOL_MAX"),
  indexer: () => setting("indexer", indexerConfig, "PG_POOL_MAX"),
  "chat-door": () => setting("chat-door", chatDoorConfig, "PG_POOL_MAX"),
  migrate: () => 2,
  openfga: () => Number(compose.services.openfga?.environment?.OPENFGA_DATASTORE_MAX_OPEN_CONNS),
};

test("every pool, plus a second API mid-restart and superuser slots, fits under max_connections", () => {
  const command = compose.services.postgres?.command;
  const flag = (Array.isArray(command) ? command : []).find((part) => part.startsWith("max_connections="));
  const max = Number(flag?.split("=")[1]);
  const used = Object.fromEntries(Object.entries(POOLS).map(([service, pools]) => [service, pools()]));
  expect(Object.values(used).every((count) => Number.isInteger(count) && count > 0)).toBe(true);
  // superuser_reserved_connections defaults to 3 (PostgreSQL 18, runtime-config-connection).
  const total = Object.values(used).reduce((sum, count) => sum + count, 0) + (used.api ?? 0) + 3;
  expect(total).toBeLessThanOrEqual(max);
});

test("the backend role admits every pool of the API, a second API mid-restart and the graph worker", async () => {
  const migrations = join(import.meta.dir, "..", "packages", "db", "migrations");
  const limits: number[] = [];
  for (const file of [...new Bun.Glob("*/migration.sql").scanSync(migrations)].sort()) {
    const sql = await Bun.file(join(migrations, file)).text();
    for (const [, limit] of sql.matchAll(/^ALTER ROLE backend CONNECTION LIMIT (\d+);$/gm)) limits.push(Number(limit));
  }
  expect(2 * apiAsBackend() + workerAsBackend()).toBeLessThanOrEqual(limits.at(-1) ?? 0);
});

test("every service that reaches the app Postgres is counted", () => {
  const onPostgres = Object.entries(compose.services)
    .filter(
      ([, service]) =>
        service.environment?.PG_HOST === "postgres" || service.environment?.OPENFGA_DATASTORE_ENGINE === "postgres",
    )
    .map(([name]) => name)
    .filter((name) => name !== "openfga-migrate");
  expect(onPostgres.filter((name) => !(name in POOLS))).toEqual([]);
});
