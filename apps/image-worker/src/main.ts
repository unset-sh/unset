// The image worker process. It holds no database role, store key or session, only its own TLS identity, and answers
// only the API and the picture proxy over mutual TLS on their own internal network (deploy/services/image-worker/compose.yaml).
import { readFileSync } from "node:fs";
import { listenFrom } from "./listen.ts";
import { createWorker } from "./worker.ts";

const listen = listenFrom(process.env, (path) => readFileSync(path, "utf8"));
if (!listen.ok) {
  process.stderr.write(`image-worker: ${listen.reason}\n`);
  process.exit(1);
}
const { hostname, port, probePort, tls } = listen;
Bun.serve({ hostname, port, ...(tls === undefined ? {} : { tls }), ...createWorker() });
// GET /health in plain HTTP on loopback, for the image's HEALTHCHECK, which has no client certificate.
Bun.serve({
  hostname: "127.0.0.1",
  port: probePort,
  routes: { "/health": new Response("ok") },
  fetch: () => new Response(null, { status: 404 }),
});
