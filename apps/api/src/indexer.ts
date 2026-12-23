// Separate process: a reader of Tap's channel writing members' public sh.unset records into the AppView index, as
// Postgres role `indexer`. One process reads at a time (wiring/index-reader.ts); another one waits. Its configuration
// (indexerConfig) holds only Tap, its own database login and the probe port.
import { bootOrExit, heartbeat, NO_BODY_BYTES, onProcessEvents, probeAnswer } from "@unset-sh/server-kit";
import { indexerConfig } from "./config.ts";
import { createNetGuard } from "./libs/egress/index.ts";
import { connectionOf } from "./libs/postgres/config.ts";
import { createPool, ping } from "./libs/postgres/pool.ts";
import { requireSchema } from "./libs/postgres/require-schema.ts";
import { createLogger } from "./shared/log/index.ts";
import { createIndexReader } from "./wiring/index-reader.ts";

const config = bootOrExit(indexerConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const connection = connectionOf(config);
// It has no setting that says whether members are real. The API has, and does not start there on what is only reported here.
await requireSchema(connection, log, { membersAreReal: false });
const poolOf = (max: number) =>
  createPool({ connection, service: "indexer", max, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S, log });
const [pool, lockPool] = [poolOf(config.PG_POOL_MAX), poolOf(1)];

// Above the channel's one-minute reopen wait: Tap gone for three minutes, or a write hung that long, reads as down.
const pulse = heartbeat(3 * 60_000);
const shutdown = new AbortController();
const reader = createIndexReader({
  log,
  guard: createNetGuard({ internalHosts: [], allowLoopback: false, commit: config.UNSET_COMMIT }),
  pool,
  lockPool,
  url: new URL(config.TAP_URL),
  password: config.TAP_ADMIN_PASSWORD.reveal(),
  beat: pulse.beat,
});
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  maxRequestBodySize: NO_BODY_BYTES,
  fetch: probeAnswer(
    async () =>
      pulse.fresh() &&
      (await ping(pool).then(
        () => true,
        () => false,
      )),
    undefined,
    reader.counts,
  ),
});
const running = (async () => {
  try {
    await reader.run(shutdown.signal);
  } finally {
    await probe.stop();
    await Promise.all([pool.close({ timeout: 0 }), lockPool.close({ timeout: 0 })]);
  }
})();
onProcessEvents(log, () => {
  shutdown.abort();
  return running;
});
await running;
