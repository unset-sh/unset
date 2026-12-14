// The image worker process: no database role, store key or session, only its own TLS identity.
import { defineLogger, onProcessEvents, probeAnswer, watchCertificate } from "@unset-sh/server-kit";
import { listenFrom } from "./listen.ts";
import { createWorker } from "./worker.ts";

const listen = listenFrom(process.env);
if (!listen.ok) {
  process.stderr.write(`image-worker: ${listen.reason}\n`);
  process.exit(1);
}
const { hostname, port, probePort, tls, commit, env } = listen;
const log = defineLogger(["convert.done", "tls.cert_expiring"], (error) =>
  error instanceof Error ? error.name : "unknown",
)({
  service: "image-worker",
  commit,
  env,
});
const worker = createWorker(undefined, (fields) => log.info("convert.done", fields));
const server = Bun.serve({ hostname, port, ...(tls === undefined ? {} : { tls }), ...worker });
// GET /health in plain HTTP on loopback, for the image's HEALTHCHECK, which has no client certificate.
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: probePort,
  fetch: probeAnswer(() => Promise.resolve(true), tls?.cert),
});
const unwatch = tls && watchCertificate(tls.cert, (count) => log.warn("tls.cert_expiring", { count }));
onProcessEvents(log, () => {
  if (unwatch) unwatch();
  return Promise.all([server.stop(), probe.stop()]);
});
