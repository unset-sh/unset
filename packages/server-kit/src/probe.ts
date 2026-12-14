// The container image's health probe, and the heartbeat a worker loop keeps so a stuck loop reads as down.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type Probe = { readonly hostname: string; readonly port: number; readonly stop: () => Promise<void> };

/**
 * GET /health in plain HTTP on 127.0.0.1 only, for the image's HEALTHCHECK: under mutual TLS a probe inside the
 * container has no client certificate, and must not be given one. It answers nothing else, and nothing outside the
 * container reaches loopback. A `ready` that throws counts as down. Resolves once listening; port 0 picks a free one.
 */
export function serveProbe(ready: () => Promise<boolean>, port: number): Promise<Probe> {
  const server = createServer((request, response) => {
    if (request.method !== "GET" || new URL(request.url ?? "/", "http://probe").pathname !== "/health") {
      response.writeHead(404).end();
      return;
    }
    void ready()
      .catch(() => false)
      .then((ok) => {
        response
          .writeHead(ok ? 200 : 503, { "content-type": "application/json" })
          .end(JSON.stringify({ status: ok ? "ok" : "unavailable" }));
      });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      resolve({
        hostname: address.address,
        port: address.port,
        stop: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

export type Heartbeat = { readonly beat: () => void; readonly fresh: () => boolean };

/** Fresh while the last beat is younger than `maxAgeMs`; a new heartbeat counts as just beaten. */
export function heartbeat(maxAgeMs: number, now: () => number = Date.now): Heartbeat {
  let last = now();
  return {
    beat: () => {
      last = now();
    },
    fresh: () => now() - last < maxAgeMs,
  };
}
