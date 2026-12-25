// The container image's health probe answer, and the heartbeat a worker loop keeps so a stuck loop reads as down.
import { X509Certificate } from "node:crypto";

/** The body cap of a listener that answers health probes and reads no body; Bun's own default is 128 MiB. */
export const NO_BODY_BYTES = 1_024;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Well under the 3 s the image's HEALTHCHECK waits for the whole answer. */
const COUNTS_WITHIN_MS = 1_000;
export const CERT_WARN_DAYS = 21;

/**
 * The answer to the image's HEALTHCHECK, for a plain HTTP listener each app opens on 127.0.0.1, unless PROBE_HOST opens it (docs/decisions/0036): under mutual TLS
 * a probe inside the container has no client certificate, and must not be given one. GET /health says whether the process
 * can serve now, and GET /health/live only that it runs: it asks nothing else, since a restart brings back no Postgres,
 * so it is what decides on a restart. A `ready` that throws counts as down. `counts` are shown for whoever watches: they never change the status, and are left
 * out when they fail or take over a second. `stopping` is asked last, so no answer says ok once the process has begun to stop. Web-standard Request and Response, so each app hosts it with its own server.
 */
export function probeAnswer(
  ready: () => Promise<boolean>,
  certificate?: string,
  counts?: () => Promise<Record<string, number>>,
  stopping?: () => boolean,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const path = request.method === "GET" ? new URL(request.url).pathname : undefined;
    if (path === "/health/live") return Response.json({ status: "ok" });
    if (path !== "/health") return new Response(null, { status: 404 });
    const counted = withinLimit(counts);
    let ok = await ready().catch(() => false);
    let days = {};
    if (certificate !== undefined) {
      try {
        days = { certDaysLeft: certificateDaysLeft(certificate) };
      } catch {
        ok = false;
      }
    }
    const shown = await counted;
    if (stopping?.() === true) ok = false;
    return Response.json({ status: ok ? "ok" : "unavailable", ...days, ...shown }, { status: ok ? 200 : 503 });
  };
}

export type ProbeAnswer = { readonly status: number; readonly body: Readonly<Record<string, unknown>> };

/** What a probe says on GET /health, this container's own unless `host` names another, or `undefined` for no answer. */
export async function askProbe(port: number, host = "127.0.0.1"): Promise<ProbeAnswer | undefined> {
  try {
    const response = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(5_000) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  } catch {
    // The caller tells of it as "no answer".
    return undefined;
  }
}

/** The counts, or none when they fail or are late: the status is what matters to whoever restarts a container. */
async function withinLimit(counts?: () => Promise<Record<string, number>>): Promise<Record<string, number>> {
  if (counts === undefined) return {};
  const late = Promise.withResolvers<Record<string, number>>();
  const timer = setTimeout(() => late.resolve({}), COUNTS_WITHIN_MS);
  try {
    return await Promise.race([counts().catch(() => ({})), late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export function certificateDaysLeft(pem: string, now: number = Date.now()): number {
  return Math.floor((Date.parse(new X509Certificate(pem).validTo) - now) / DAY_MS);
}

export function watchCertificate(
  pem: string,
  expiring: (daysLeft: number) => void,
  now: () => number = Date.now,
): () => void {
  const check = () => {
    const days = certificateDaysLeft(pem, now());
    if (days <= CERT_WARN_DAYS) expiring(days);
  };
  check();
  const timer = setInterval(check, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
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
