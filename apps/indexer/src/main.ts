// The indexer's process: one reader of Tap's channel writing members' public sh.unset records into appview. Run as many
// as load needs; Tap shares its channel among them and keeps each repo's events in order.
import { bootOrExit, defineLogger } from "@unset-sh/server-kit";
import { SQL } from "bun";
import { configSchema } from "./config.ts";
import { consume } from "./consume.ts";
import { createStore } from "./store.ts";

const config = bootOrExit(configSchema);
const createLogger = defineLogger(["event_refused", "store_failed", "channel_open", "channel_closed"], (error) =>
  error instanceof Error ? error.name : "unknown",
);
const log = createLogger({ service: "indexer", commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const pool = new SQL({
  adapter: "postgres",
  hostname: config.PG_HOST,
  port: config.PG_PORT,
  database: config.PG_DATABASE,
  username: config.PG_USER,
  password: config.PG_PASSWORD.reveal(),
  tls: config.PG_SSLMODE === "disable" ? false : { rejectUnauthorized: true },
  max: config.PG_POOL_MAX,
  connectionTimeout: 5,
  idleTimeout: 30,
  connection: { application_name: "indexer" },
});

const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => stop.abort());
const password = config.TAP_ADMIN_PASSWORD?.reveal();
await consume({
  url: new URL(config.TAP_URL),
  store: createStore(pool),
  log: (event, fields) => (event === "store_failed" ? log.warn(event, fields) : log.info(event, fields)),
  ...(password === undefined ? {} : { authorization: `Basic ${btoa(`admin:${password}`)}` }),
  signal: stop.signal,
});
await pool.close();
