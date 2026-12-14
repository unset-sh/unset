// The container image's health probe answer, and the heartbeat a worker loop keeps so a stuck loop reads as down.

/**
 * The answer to the image's HEALTHCHECK, for a plain HTTP listener each app opens on 127.0.0.1 only: under mutual TLS
 * a probe inside the container has no client certificate, and must not be given one. Only GET /health answers; a
 * `ready` that throws counts as down. Web-standard Request and Response, so each app hosts it with its own server.
 */
export function probeAnswer(ready: () => Promise<boolean>): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/health")
      return new Response(null, { status: 404 });
    const ok = await ready().catch(() => false);
    return Response.json({ status: ok ? "ok" : "unavailable" }, { status: ok ? 200 : 503 });
  };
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
