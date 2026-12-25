// Starts the HTTP server for the internal API and writes one log line per response. The line holds the route
// template, never the raw path, so a handle or DID in a URL never reaches the log (shared/log).
import {
  BodyTooLargeError,
  MAX_REQUEST_BODY_BYTES,
  NO_BODY_BYTES,
  onProcessEvents,
  probeAnswer,
  readCapped,
  requestIdOf,
  watchCertificate,
  withRequestId,
} from "@unset-sh/server-kit";
import { type AnyElysia, Elysia } from "elysia";
import { SPACE_COPY_FILE_LENGTH } from "./modules/chat/model.ts";
import { MAX_UPLOAD_BYTES } from "./modules/image/model.ts";
import { MAX_PREFERENCES_BODY_BYTES } from "./modules/preferences/model.ts";
import type { Logger } from "./shared/log/index.ts";
import { withAsker } from "./shared/identity/index.ts";
import { stepsField, withSteps } from "./shared/log/steps.ts";
import { type InternalApiDeps, internalApi } from "./app.ts";
import { apiDocumentation } from "./openapi.ts";
import { PROBLEM_CONTENT_TYPE, problem } from "./shared/http/problem.ts";
import type { Readiness } from "./shared/http/health/service.ts";
import { createPlaces } from "./shared/http/places.ts";
import { createUploadPlaces } from "./shared/http/upload-places.ts";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const);
type Method = typeof METHODS extends Set<infer M> ? M : never;
const isMethod = (value: string): value is Method => (METHODS as Set<string>).has(value);

const UPLOAD = "POST /me/images";

/**
 * Ordinary JSON bodies fit in MAX_REQUEST_BODY_BYTES, 32 KiB, which replaces Bun's 128 MiB default
 * (`maxRequestBodySize`). The OAuth callback query is 4096 bytes plus a nonce. A passkey answer is the other large one:
 * web allows 8 KiB for that form, and the WebAuthn JSON field is capped at 16 KiB, so the field, the ceremony and the
 * name fit together. A declared Content-Length above the cap is a problem document. Bun answers a larger socket body
 * with an empty 413 before the application runs.
 *
 * Larger bodies: a picture upload (modules/image), preferences source overrides (modules/preferences), and the chat
 * door's key copy (modules/chat), a 5 MiB file in base64url beside its envelope. Whose they are is known only once they
 * are read, so few are held at once (LARGE_BODIES_HELD). Bun's socket cap is the largest, so
 * each can arrive at all; the gate below holds every other route to MAX_REQUEST_BODY_BYTES.
 */
const LARGE_BODIES: Readonly<Record<string, number>> = {
  "PATCH /me/preferences": MAX_PREFERENCES_BODY_BYTES,
  [UPLOAD]: MAX_UPLOAD_BYTES,
  "POST /chat-door/space-copies": SPACE_COPY_FILE_LENGTH + 8192,
};
/**
 * How many larger bodies each of these routes holds at once, from the first byte to the answer: a body stays in memory
 * while it is handled. A picture has places of its own (shared/http/upload-places.ts).
 */
export const LARGE_BODIES_HELD = 6;
/** How long the next one waits, as an upload does: well short of what web and the chat door give the whole call. */
const LARGE_BODY_WAIT_MS = 4_000;
const SOCKET_BODY_BYTES = MAX_UPLOAD_BYTES;

const endpointOf = (request: Request) => `${request.method} ${new URL(request.url).pathname}`;

/** The largest body this request's route takes. */
const bodyCap = (request: Request): number => LARGE_BODIES[endpointOf(request)] ?? MAX_REQUEST_BODY_BYTES;

/** The body's declared size, or infinity when the header is present but not a decimal byte count. */
function declaredBodyLength(request: Request): number | undefined {
  const header = request.headers.get("content-length");
  if (header === null) return undefined;
  if (!/^\d+$/.test(header)) return Number.POSITIVE_INFINITY;
  const length = Number(header);
  return Number.isSafeInteger(length) ? length : Number.POSITIVE_INFINITY;
}

/** How long an ordinary body may take to arrive. Web and the chat door send theirs whole, over the internal network. */
export const BODY_MS = 10_000;

/**
 * `request` with its whole body read, or why it cannot be: over `cap`, or not here in time. Bytes are counted as they
 * arrive, since a chunked body declares no length and Elysia would read all of it.
 */
async function withBody(request: Request, cap: number, bodyMs: number): Promise<Request | "too_large" | "incomplete"> {
  if (request.body === null) return request;
  try {
    const body = await readCapped(request, cap, AbortSignal.timeout(bodyMs));
    return new Request(request.url, { method: request.method, headers: request.headers, body, signal: request.signal });
  } catch (error) {
    return error instanceof BodyTooLargeError ? "too_large" : "incomplete";
  }
}

/** Runs each request under its request id (web's, when it sent a well-formed one, or a new one), its own step totals and
 * its own asker. */
const underRequestId =
  (handle: (request: Request, ...rest: unknown[]) => Response | Promise<Response>) =>
  (request: Request, ...rest: unknown[]) =>
    withRequestId(requestIdOf(request.headers), () => withSteps(() => withAsker(() => handle(request, ...rest))));

/** The internal API with its request log, not yet listening. `limits`: how long a large body waits and any may take. */
export function createServer(deps: InternalApiDeps, log: Logger, limits?: { waitMs?: number; bodyMs?: number }) {
  const started = new WeakMap<Request, number>();
  const places = new Map(
    Object.keys(LARGE_BODIES)
      .filter((endpoint) => endpoint !== UPLOAD)
      .map((endpoint) => [endpoint, createPlaces(LARGE_BODIES_HELD, limits?.waitMs ?? LARGE_BODY_WAIT_MS)]),
  );
  /** How each request with a large body gives its place back. */
  const held = new WeakMap<Request, () => void>();
  const givingBack =
    (handle: (request: Request, ...rest: unknown[]) => Response | Promise<Response>) =>
    async (request: Request, ...rest: unknown[]) => {
      try {
        return await handle(request, ...rest);
      } finally {
        held.get(request)?.();
      }
    };
  const api = internalApi(deps, log, createUploadPlaces(limits));
  // Elysia 2 can omit `Context.route` for a static route. Log only a registered template, never an unknown path.
  const app = new Elysia()
    .wrap(underRequestId)
    .wrap(givingBack)
    .onRequest(async (context) => {
      const { request, set, status } = context;
      const begun = performance.now();
      started.set(request, begun);
      const cap = bodyCap(request);
      const refuse = (code: 400 | 413 | 503) => {
        set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
        if (code === 503) return status(503, problem(503, "busy"));
        return code === 413
          ? status(413, problem(413, "payload_too_large"))
          : status(400, problem(400, "invalid_request"));
      };
      const declared = declaredBodyLength(request);
      if ((declared ?? 0) > cap) return refuse(413);
      // The picture route reads its own body, once it knows whose it is (shared/http/upload-places.ts).
      if (endpointOf(request) === UPLOAD) return;
      const place = places.get(endpointOf(request));
      // One that declares no length may turn out as large.
      if (place !== undefined && request.body !== null && (declared ?? cap) > MAX_REQUEST_BODY_BYTES) {
        const giveBack = await place(request.signal);
        if (giveBack === null) return refuse(503);
        held.set(request, giveBack);
      }
      const whole = await withBody(request, cap, limits?.bodyMs ?? BODY_MS);
      if (typeof whole === "string") return refuse(whole === "too_large" ? 413 : 400);
      // Elysia parses `context.request` (dist/adapter/web-standard/parse.mjs, 2.0.0-rc.10).
      context.request = whole;
      started.set(whole, begun);
    })
    .onAfterResponse(({ request, route, path, set }) => {
      const begun = started.get(request);
      const template = route ?? path;
      const steps = stepsField();
      log.info("http.request", {
        route: templates.has(template) ? template : "/*",
        ...(isMethod(request.method) ? { method: request.method } : {}),
        status: typeof set.status === "number" ? set.status : 200,
        ...(begun === undefined ? {} : { ms: Math.round(performance.now() - begun) }),
        ...(steps === undefined ? {} : { steps }),
      });
    })
    .use(api)
    .use(apiDocumentation());
  const templates = new Set(app.routes.map((r) => r.path));
  return app;
}

/**
 * PEM text for the internal API's mutual TLS: backend's certificate and key, and the CA that signs every caller's
 * certificate (web, chat-door).
 */
export type InternalTls = { readonly cert: string; readonly key: string; readonly clientCa: string };

/**
 * Bun.serve's TLS for `tls`: a client must show a certificate from `clientCa`, or the handshake fails before any
 * request reaches a route. `ca` replaces the public CAs, and `rejectUnauthorized` refuses a certificate that does not
 * verify against it.
 */
export const serverTls = (tls: InternalTls) =>
  ({ cert: tls.cert, key: tls.key, ca: tls.clientCa, requestCert: true, rejectUnauthorized: true }) as const;

/**
 * Seconds a connection may sit silent before Bun closes it, longer than the slowest route: a member's run of a plugin
 * waits for the plugin's whole timeout and grace, and a socket closed mid-run would lose its answer.
 */
export const API_IDLE_TIMEOUT_S = 60;

/**
 * The listen options for the internal API. Plain HTTP is dev and test only (config.ts), so it stays on loopback and
 * is not reachable on the machine's other addresses. Mutual TLS names `0.0.0.0` on purpose: inside the image the
 * published port is that interface, and the client certificate is what admits a caller. Hostname and
 * `maxRequestBodySize` are always set, so Bun's defaults (and its 128 MiB body limit) never apply.
 */
export function apiListen(port: number, tls?: InternalTls) {
  const base = { port, maxRequestBodySize: SOCKET_BODY_BYTES, idleTimeout: API_IDLE_TIMEOUT_S } as const;
  if (tls === undefined) return { hostname: "127.0.0.1", ...base } as const;
  return { hostname: "0.0.0.0", ...base, tls: serverTls(tls) } as const;
}

/**
 * Listens on `port`, over mutual TLS when `tls` is given (plain HTTP only in dev and test, config.ts), and stops
 * taking requests on SIGTERM or SIGINT, letting those in flight finish, though a health answer among them says no.
 * `onShutdown` ends the process's own work then, and `stopWithinMs` is how long the whole stop may take (default: server-kit's).
 */
export function serve(
  app: AnyElysia,
  { ready, stop: notReady, stopping }: Readiness,
  log: Logger,
  ports: { readonly api: number; readonly probe: number; readonly probeHost?: string },
  tls?: InternalTls,
  onShutdown?: () => Promise<void>,
  /** Run once the requests in flight are done. */
  onDrained?: () => Promise<void>,
  stopWithinMs?: number,
  /** Counts the health answer shows beside its status, which they never change. */
  counts?: () => Promise<Record<string, number>>,
) {
  let probe: Bun.Server<undefined> | undefined;
  try {
    app.listen(apiListen(ports.api, tls));
    probe = Bun.serve({
      hostname: ports.probeHost ?? "127.0.0.1",
      port: ports.probe,
      maxRequestBodySize: NO_BODY_BYTES,
      fetch: probeAnswer(ready, tls?.cert, counts, stopping),
    });
  } catch (error) {
    log.error("http.listen_failed", { kind: error instanceof Error ? error.name : typeof error });
    process.exit(1);
  }
  const unwatch =
    tls === undefined ? undefined : watchCertificate(tls.cert, (count) => log.warn("tls.cert_expiring", { count }));
  const stop = async () => {
    notReady();
    log.info("http.drain");
    unwatch?.();
    // Housekeeping stops alongside the HTTP drain: the application owns those resources, not Elysia's listener.
    const results = await Promise.allSettled([
      Promise.resolve().then(() => onShutdown?.()),
      Promise.resolve().then(() => app.stop()),
      Promise.resolve().then(() => probe?.stop()),
    ]);
    results.push(...(await Promise.allSettled([Promise.resolve().then(() => onDrained?.())])));
    const failed = results.filter((result) => result.status === "rejected");
    for (const result of failed) log.logError(result.reason);
    return failed.length > 0 ? 1 : 0;
  };
  onProcessEvents(log, stop, stopWithinMs === undefined ? {} : { graceMs: stopWithinMs });
  return app;
}
