// The container image's health probe, and the heartbeat a worker loop keeps so a stuck loop reads as down.

/**
 * GET /health in plain HTTP on 127.0.0.1 only, for the image's HEALTHCHECK: under mutual TLS a probe inside the
 * container has no client certificate, and must not be given one. It answers nothing else, and nothing outside the
 * container reaches loopback. A `ready` that throws counts as down.
 */
export function serveProbe(ready: () => Promise<boolean>, port: number) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: async (request) => {
      if (new URL(request.url).pathname !== "/health" || request.method !== "GET")
        return new Response(null, { status: 404 });
      const ok = await ready().catch(() => false);
      return Response.json({ status: ok ? "ok" : "unavailable" }, { status: ok ? 200 : 503 });
    },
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
