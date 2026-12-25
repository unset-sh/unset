// The Postgres connection budgets of Coolify's staging and of K3s. Coolify's: every pool each service can open, from compose.coolify.yaml and each app's
// config defaults, must fit under max_connections with room for two more APIs: one starting, and one still stopping. A service that
// opens a new pool, or a new service on this Postgres, adds its line to POOLS.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { declarations, type Fields, type Schema } from "@unset-sh/server-kit";
import { backendConfig, indexerConfig } from "../apps/api/src/config.ts";
import { configSchema as chatDoorConfig } from "../apps/chat-door/src/config.ts";
import { fixedPools, loginLimits } from "./api-connections.ts";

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

/** Only a superuser gets the last ones (superuser_reserved_connections, whose default in PostgreSQL 18 is 3). */
const RESERVED = 3;
/** What must stay free, for whatever connects that nobody counted. */
const SPARE = 20;
/** API copies at once in the middle of a restart, one of them still ending its work. */
const COPIES = 3;
const FIXED = await fixedPools();
/** Most connections one API copy opens as `backend`. */
const apiAsBackend = () =>
  setting("api", backendConfig, "PG_POOL_MAX") + setting("api", backendConfig, "LOCK_POOL_MAX") + FIXED;

/** Most connections each service on the app Postgres can hold; `backend_auth` has its own pool, and other services one. */
const POOLS: Record<string, () => number> = {
  api: () => apiAsBackend() + setting("api", backendConfig, "PG_AUTH_POOL_MAX"),
  // Its pool, and the one its turn to read is asked for on (src/indexer.ts).
  indexer: () => setting("indexer", indexerConfig, "PG_POOL_MAX") + 1,
  "chat-door": () => setting("chat-door", chatDoorConfig, "PG_POOL_MAX"),
  migrate: () => 2,
  // packages/db src/plugin-switch-cli.ts, which an operator runs beside the services.
  "plugin-switch": () => 1,
};

test("every pool, of three APIs mid-restart, and the superuser slots fit under max_connections", () => {
  const command = compose.services.postgres?.command;
  const flag = (Array.isArray(command) ? command : []).find((part) => part.startsWith("max_connections="));
  const max = Number(flag?.split("=")[1]);
  const used = Object.fromEntries(Object.entries(POOLS).map(([service, pools]) => [service, pools()]));
  expect(Object.values(used).every((count) => Number.isInteger(count) && count > 0)).toBe(true);
  const total = Object.values(used).reduce((sum, count) => sum + count, 0) + (COPIES - 1) * (used.api ?? 0);
  // The nightly dump, one database at a time (backup.sh), and the health check are the superuser's: two of the reserved.
  expect(total).toBeLessThanOrEqual(max - RESERVED - SPARE);
});

test("each login admits every pool that uses it, of three APIs mid-restart", async () => {
  // The API's jobs run inside it, so its copies' pools are all there is as `backend`.
  const most: Record<string, number> = {
    backend: COPIES * apiAsBackend(),
    backend_auth: COPIES * setting("api", backendConfig, "PG_AUTH_POOL_MAX"),
    door: setting("chat-door", chatDoorConfig, "PG_POOL_MAX"),
    indexer: setting("indexer", indexerConfig, "PG_POOL_MAX") + 1,
    plugin_operator: 1,
    // On K3s only: the list of deleted accounts.
    deletion_reader: 1,
  };
  const limits = await loginLimits();
  expect(Object.keys(limits).sort()).toEqual(Object.keys(most).sort());
  expect(Object.entries(most).filter(([login, count]) => count > (limits[login] ?? 0))).toEqual([]);
});

/**
 * With these the API compares or reads the public records, and each copy opens up to three more as `indexer`
 * (libs/tap/public-index.ts). Only K3s sets them, so only there are they counted.
 */
const AS_INDEXER = /^(TAP_URL|PG_INDEXER_PASSWORD(_FILE)?)$/;

test("every service that reaches the app Postgres is counted", () => {
  const { environment = {} } = compose.services.api ?? {};
  expect(Object.keys(environment).filter((key) => AS_INDEXER.test(key))).toEqual([]);
  const onPostgres = Object.entries(compose.services)
    .filter(([, service]) => service.environment?.PG_HOST === "postgres")
    .map(([name]) => name);
  expect(onPostgres.filter((name) => !(name in POOLS))).toEqual([]);
});

test("on K3s the pools of two APIs and two still stopping fit what their logins and Postgres admit", async () => {
  const root = join(import.meta.dir, "..", "deploy");
  type Workload = {
    kind: string;
    metadata: { name: string };
    spec: {
      replicas?: number;
      strategy?: { rollingUpdate?: { maxSurge?: number; maxUnavailable?: number } };
      template?: {
        spec: { containers: { env?: { name: string; value?: string }[] }[] };
      };
    };
  };
  const workloads: Workload[] = [];
  for (const path of new Bun.Glob("services/*/kubernetes.yaml").scanSync(root)) {
    const read = Bun.YAML.parse(await Bun.file(join(root, path)).text()) as Workload | (Workload | null)[];
    workloads.push(...[read].flat().filter((each) => each !== null));
  }
  const named = (name: string) => {
    const found = workloads.find(({ kind, metadata }) => kind === "Deployment" && metadata.name === name);
    if (found === undefined) throw new Error(`no deployment ${name}`);
    return found.spec;
  };
  const shared = await Bun.file(join(root, "environments", "k3s-staging", "app", "api.env")).text();
  /** What the container is given itself, else what the API's file sets, else the config's default. */
  const set = (name: string, key: string, file = "", fallback?: unknown) => {
    const own = named(name).template?.spec.containers[0]?.env?.find((each) => each.name === key)?.value;
    const value = Number(own ?? new RegExp(`^${key}=(\\d+)$`, "m").exec(file)?.[1] ?? fallback);
    if (!Number.isInteger(value) || value < 1) throw new Error(`${name} has no ${key}`);
    return value;
  };
  const defaultOf = <F extends Fields>(schema: Schema<F>, key: string) =>
    declarations(schema).find((declaration) => declaration.key === key)?.default;
  const ofApi = (key: string) => set("api", key, shared, defaultOf(backendConfig, key));

  const { replicas = 1, strategy } = named("api");
  const { maxSurge, maxUnavailable } = strategy?.rollingUpdate ?? {};
  if (maxSurge === undefined || maxUnavailable === undefined) throw new Error("the API's rollout is not set");
  expect(maxUnavailable + maxSurge).toBeGreaterThan(0);
  // A copy that is stopping no longer counts for Kubernetes, which promises no time by which it has gone. So every
  // earlier copy may still be there beside every new one. `minReadySeconds` makes that rare; nothing here relies on it.
  const copies = 2 * replicas + maxSurge;
  expect(copies).toBe(4);
  const asBackend = copies * (ofApi("PG_POOL_MAX") + ofApi("LOCK_POOL_MAX") + FIXED);
  const asAuth = copies * ofApi("PG_AUTH_POOL_MAX");
  const limits = await loginLimits();
  expect(asBackend).toBeLessThanOrEqual(limits.backend ?? 0);
  expect(asAuth).toBeLessThanOrEqual(limits.backend_auth ?? 0);

  // This environment has no chat door.
  expect(workloads.map(({ metadata }) => metadata.name)).not.toContain("chat-door");
  // Each copy of the API that reads the public records (index-in-api/): two that write and compare, and one for the turn.
  // The indexer has one for the turn too, and is still there, or there already, while one takes over from the other.
  const OF_API = 3;
  const indexer = copies * OF_API + set("indexer", "PG_POOL_MAX", "", defaultOf(indexerConfig, "PG_POOL_MAX")) + 1;
  expect(indexer).toBeLessThanOrEqual(limits.indexer ?? 0);
  const MIGRATE = 2;
  const postgres = await Bun.file(join(root, "services", "postgres", "kubernetes.yaml")).text();
  const most = Number(/max_connections: "(\d+)"/.exec(postgres)?.[1]);
  const standbys = Number(/^ {2}instances: (\d+)$/m.exec(postgres)?.[1]) - 1;
  // CloudNativePG 1.31.0 opens at most three connections for each login and database (pkg/management/postgres/pool/
  // pool.go). On the primary: its metrics login on `postgres` and `unset`, each standby's slot upkeep on `postgres`, and
  // the superuser on both. Replication itself has slots of its own (PostgreSQL 12's release notes, max_wal_senders).
  const OPERATOR = 3;
  // The nightly dump, one database at a time, and the list of deleted accounts, each as `migrator` (backup/dump.sh).
  const BACKUP = 2;
  const ordinary = asBackend + asAuth + indexer + MIGRATE + BACKUP + OPERATOR * 2 + OPERATOR * standbys;
  expect(ordinary).toBeLessThanOrEqual(most - RESERVED - SPARE);
  expect(ordinary + OPERATOR * 2).toBeLessThanOrEqual(most - SPARE);
});
