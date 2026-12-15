// The indexer's process: one reader of Tap's channel writing members' public sh.unset records into appview. Run as many
// as load needs; Tap shares its channel among them and keeps each repo's events in order.
import { bootOrExit, connectionOf, defineLogger, heartbeat, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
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
  ...connectionOf(config),
  max: config.PG_POOL_MAX,
  connectionTimeout: config.PG_CONNECT_TIMEOUT_S,
  idleTimeout: 30,
  connection: { application_name: "indexer" },
});

// Above the channel's one-minute reopen wait: Tap gone for three minutes, or a write hung that long, reads as down.
const pulse = heartbeat(3 * 60_000);
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: probeAnswer(
    async () =>
      pulse.fresh() &&
      (await pool`SELECT 1`.then(
        () => true,
        () => false,
      )),
  ),
});
const shutdown = new AbortController();
const password = config.TAP_ADMIN_PASSWORD?.reveal();
const running = (async () => {
  try {
    await consume({
      url: new URL(config.TAP_URL),
      store: createStore(pool),
      log: (event, fields) => (event === "store_failed" ? log.warn(event, fields) : log.info(event, fields)),
      ...(password === undefined ? {} : { authorization: `Basic ${btoa(`admin:${password}`)}` }),
      signal: shutdown.signal,
      beat: pulse.beat,
    });
  } finally {
    await probe.stop();
    await pool.close();
  }
})();
onProcessEvents(log, () => {
  shutdown.abort();
  return running;
});
await running;
