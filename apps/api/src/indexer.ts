// Separate process: one reader of Tap's channel writing members' public sh.unset records into the AppView index, as
// Postgres role `indexer`. Run as many as load needs; Tap shares its channel among them and keeps each repo's events
// in order. Its configuration (indexerConfig) holds only Tap, its own database login and the probe port.
import { bootOrExit, heartbeat, NO_BODY_BYTES, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
import { indexerConfig } from "./config.ts";
import { createIndexWriter } from "./libs/postgres/appview-ingest.ts";
import { connectionOf } from "./libs/postgres/config.ts";
import { createPool } from "./libs/postgres/pool.ts";
import { requireSchema } from "./libs/postgres/require-schema.ts";
import { consume } from "./libs/tap/consume.ts";
import { createLogger } from "./shared/log/index.ts";

const EVENTS = {
  store_failed: "index.store_failed",
  event_refused: "index.event_refused",
  channel_open: "index.channel_open",
  channel_silent: "index.channel_silent",
  channel_closed: "index.channel_closed",
} as const;

const config = bootOrExit(indexerConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const connection = connectionOf(config);
await requireSchema(connection, log);
const pool = createPool({
  connection,
  service: "indexer",
  max: config.PG_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});

// Above the channel's one-minute reopen wait: Tap gone for three minutes, or a write hung that long, reads as down.
const pulse = heartbeat(3 * 60_000);
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  maxRequestBodySize: NO_BODY_BYTES,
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
const running = (async () => {
  try {
    await consume({
      url: new URL(config.TAP_URL),
      store: createIndexWriter(pool),
      log: (event, fields) =>
        event === "store_failed" || event === "channel_silent"
          ? log.warn(EVENTS[event], fields)
          : log.info(EVENTS[event], fields),
      authorization: `Basic ${btoa(`admin:${config.TAP_ADMIN_PASSWORD.reveal()}`)}`,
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
