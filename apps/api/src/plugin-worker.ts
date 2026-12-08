// Separate process: raises the events plugins run for and runs them (server/plugin-worker.ts). It starts runs like the
<<<<<<< HEAD
// API does, from the same package store, runner and installations, and shares run tokens with the API through the queue
// Valkey, so a plugin's calls to Core still go to the API's broker. Its configuration (pluginWorkerConfig) holds none
// of the API's other secrets.
import { bootOrExit } from "@unset-sh/server-kit";
import { pluginWorkerConfig } from "./config.ts";
=======
// API does, from the same package store, runner and installations, and shares run tokens with the API through Valkey,
// so a plugin's calls to Core still go to the API's broker. Needs plugins and Valkey configured; it uses only the queue
// instance (VALKEY_QUEUE_URL, else VALKEY_URL).
import { bootOrExit, ConfigError, exitOnConfigError } from "@unset-sh/server-kit";
import { backendConfig } from "./config.ts";
>>>>>>> origin/staging
import { createOpenFgaAuthz } from "./adapters/openfga/index.ts";
import { createNetGuard, guardedFetch, internalPolicy } from "./adapters/egress/index.ts";
import { connectionOf } from "./adapters/postgres/config.ts";
import { createPool } from "./adapters/postgres/pool.ts";
import { createPluginInstallations } from "./adapters/postgres/plugin-installations.ts";
import { createPluginRunner } from "./adapters/plugin-runner/index.ts";
import { createPackageStore, MAX_FILE } from "./adapters/plugin-store/index.ts";
import { createPluginCatalog } from "./adapters/plugin-store/catalog.ts";
import { createPluginEvents } from "./adapters/valkey/plugin-events.ts";
import { createPluginRuns } from "./adapters/valkey/plugin-runs.ts";
import { createPlugins, PLUGIN_RUN_TIMEOUT_MS } from "./domains/plugins/index.ts";
import { runPluginWorker } from "./server/plugin-worker.ts";
import { createLogger } from "./shared/log/index.ts";

const config = bootOrExit(pluginWorkerConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const { PLUGIN_RUNNER_URL, PLUGIN_STORE_URL, PLUGIN_STORE_ACCESS_KEY, PLUGIN_STORE_SECRET_KEY } = config;
const valkey = {
<<<<<<< HEAD
  url: config.VALKEY_URL,
=======
  url: config.VALKEY_QUEUE_URL ?? VALKEY_URL,
>>>>>>> origin/staging
  timeoutMs: config.VALKEY_TIMEOUT_MS,
  ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
  ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
};
const pool = createPool({
  connection: connectionOf(config),
  service: "plugin-worker",
  max: config.PG_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
const guard = createNetGuard({
  internalHosts: config.INTERNAL_HOSTS,
  allowLoopback: false,
  commit: config.UNSET_COMMIT,
});
const storeOrigin = new URL(PLUGIN_STORE_URL).origin;
const packages = createPackageStore({
  endpoint: storeOrigin,
  accessKeyId: PLUGIN_STORE_ACCESS_KEY,
  secretAccessKey: PLUGIN_STORE_SECRET_KEY,
  fetch: guardedFetch(guard, internalPolicy("plugin-store", [storeOrigin]), { timeoutMs: 5_000, maxBytes: MAX_FILE }),
});
const { authorizer, plugins: projection } = createOpenFgaAuthz({
  url: config.OPENFGA_URL,
  storeId: config.OPENFGA_STORE_ID,
  modelId: config.OPENFGA_MODEL_ID,
  key: config.OPENFGA_KEY,
  timeoutMs: config.OPENFGA_TIMEOUT_MS,
  log,
});
const installations = createPluginInstallations(pool);
const notServedHere = () => Promise.reject(new Error("the plugin worker answers no plugin calls"));
const plugins = createPlugins({
  catalog: createPluginCatalog(packages, config.PLUGIN_PACKAGES, log),
  packages,
  store: installations,
  projection,
  runner: createPluginRunner({ url: PLUGIN_RUNNER_URL, timeoutMs: PLUGIN_RUN_TIMEOUT_MS }),
  authorizer,
  core: { readProfile: notServedHere, notify: notServedHere },
  runs: createPluginRuns(valkey),
});
const shutdown = new AbortController();
const stop = () => shutdown.abort();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
  await runPluginWorker(
    { installations, plugins, queue: createPluginEvents(valkey), log, consumer: crypto.randomUUID() },
    shutdown.signal,
  );
} finally {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  await pool.close();
}
