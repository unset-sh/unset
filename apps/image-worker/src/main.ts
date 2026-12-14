// The image worker process: no database role, store key or session, only its own TLS identity.
import { bootOrExit, defineLogger, onProcessEvents } from "@unset-sh/server-kit";
import { configSchema, listenOf } from "./listen.ts";
import { createWorker } from "./worker.ts";

const config = bootOrExit(configSchema);
const { hostname, port, probePort, tls } = listenOf(config);
const log = defineLogger(["convert.done"], (error) => (error instanceof Error ? error.name : "unknown"))({
  service: "image-worker",
  commit: config.UNSET_COMMIT,
  env: config.UNSET_ENV,
});
const worker = createWorker(undefined, (fields) => log.info("convert.done", fields));
const server = Bun.serve({ hostname, port, ...(tls === undefined ? {} : { tls }), ...worker });
// GET /health in plain HTTP on loopback, for the image's HEALTHCHECK, which has no client certificate.
const probe = Bun.serve({
  hostname: "127.0.0.1",
  port: probePort,
  routes: { "/health": new Response("ok") },
  fetch: () => new Response(null, { status: 404 }),
});
onProcessEvents(log, () => Promise.all([server.stop(), probe.stop()]));
