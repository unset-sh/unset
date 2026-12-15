// Separate process: takes the events plugins run for off the queue and has the API run them (server/jobs/plugin-worker.ts).
// It holds no secret shared with the API (decision 9): its own signing key opens a short-lived session token
// (adapters/plugin-worker), its own client certificate reaches the API's internal listener, and the queue Valkey is
// the one store it touches. Its configuration (pluginWorkerConfig) holds nothing else.
import { bootOrExit, heartbeat, onProcessEvents, probeAnswer, watchCertificate } from "@unset-sh/server-kit";
import { pluginWorkerConfig } from "./config.ts";
import { importSigningKey } from "./adapters/chat-server/index.ts";
import { createWorkerApiClient } from "./adapters/plugin-worker/api-client.ts";
import { createPluginEvents } from "./adapters/valkey/plugin-events.ts";
import { runPluginWorker } from "./server/jobs/plugin-worker.ts";
import { createLogger } from "./shared/log/index.ts";

const config = bootOrExit(pluginWorkerConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const { API_TLS_CERT: cert, API_TLS_KEY: tlsKey, API_CA: ca } = config;
const api = createWorkerApiClient({
  origin: new URL(config.API_INTERNAL_URL).origin,
  key: await importSigningKey(config.PLUGIN_WORKER_SIGNING_KEY),
  log,
  ...(cert && tlsKey && ca ? { tls: { cert: cert.reveal(), key: tlsKey.reveal(), ca: ca.reveal() } } : {}),
});
const queue = createPluginEvents(
  {
    url: config.VALKEY_URL,
    username: config.VALKEY_USER,
    timeoutMs: config.VALKEY_TIMEOUT_MS,
    ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
    ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
  },
  { log },
);
// Well above the worker's longest wait (a 60 s backoff, a 5 s queue read), so only a stuck loop reads as down.
const pulse = heartbeat(3 * 60_000);
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: probeAnswer(() => Promise.resolve(pulse.fresh()), cert?.reveal()),
});
const unwatch = cert && watchCertificate(cert.reveal(), (count) => log.warn("tls.cert_expiring", { count }));
const shutdown = new AbortController();
const running = (async () => {
  try {
    await runPluginWorker({ api, queue, log, consumer: crypto.randomUUID(), beat: pulse.beat }, shutdown.signal);
  } finally {
    if (unwatch) unwatch();
    await probe.stop();
  }
})();
onProcessEvents(log, () => {
  shutdown.abort();
  return running;
});
await running;
