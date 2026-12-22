// Starts the HTTP server for the internal API and writes one log line per response. The line holds the route
// template, never the raw path, so a handle or DID in a URL never reaches the log (shared/log).
import { onProcessEvents, requestIdOf, probeAnswer, watchCertificate, withRequestId } from "@unset-sh/server-kit";
import { type AnyElysia, Elysia } from "elysia";
import { SPACE_COPY_FILE_LENGTH } from "../../modules/chat/model.ts";
import { MAX_UPLOAD_BYTES } from "../../modules/image/model.ts";
import { MAX_PREFERENCES_BODY_BYTES } from "../../modules/preferences/model.ts";
import type { Logger } from "../../shared/log/index.ts";
import { stepsField, withSteps } from "../../shared/log/steps.ts";
import { type InternalApiDeps, internalApi } from "./internal-api.ts";
import { apiDocumentation } from "./openapi.ts";
import { PROBLEM_CONTENT_TYPE, problem } from "./problem.ts";
import { createUploadPlaces } from "./upload-places.ts";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const);
type Method = typeof METHODS extends Set<infer M> ? M : never;
const isMethod = (value: string): value is Method => (METHODS as Set<string>).has(value);

/**
 * Ordinary JSON bodies fit in 32 KiB. Larger schema-limited bodies have route-specific caps below. The OAuth callback query
 * (4096 bytes) plus a nonce. A passkey answer is the other large one: web allows 8 KiB for that form, and the
 * WebAuthn JSON field is capped at 16 KiB, so 32 KiB covers the field, the ceremony and the name together.
 * That replaces Bun's 128 MiB default (`maxRequestBodySize`). A declared Content-Length above this is a
 * problem document. Bun answers a larger socket body with an empty 413 before the application runs.
 */
export const MAX_REQUEST_BODY_BYTES = 32 * 1024;

const UPLOAD = "POST /me/images";

/**
 * Larger bodies: a picture upload (modules/image), preferences source overrides (modules/preferences), and the chat
 * door's key copy (modules/chat), a 5 MiB file in base64url beside its envelope. Bun's socket cap is the largest, so
 * each can arrive at all; the gate below holds every other route to MAX_REQUEST_BODY_BYTES.
 */
const LARGE_BODIES: Readonly<Record<string, number>> = {
  "PATCH /me/preferences": MAX_PREFERENCES_BODY_BYTES,
  [UPLOAD]: MAX_UPLOAD_BYTES,
  "POST /chat-door/space-copies": SPACE_COPY_FILE_LENGTH + 8192,
};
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

/**
 * Bytes the application would read. A declared Content-Length is trusted: the socket has already framed the body,
 * and Bun does not deliver a request whose declaration exceeds `maxRequestBodySize`. The in-process dispatcher
 * leaves that header unset, so that path measures a clone and stops once the cap is passed.
 */
async function bodyLength(request: Request, cap: number): Promise<number | undefined> {
  const declared = declaredBodyLength(request);
  if (declared !== undefined) return declared;
  if (request.body === null) return undefined;
  try {
    const reader = request.clone().body?.getReader();
    if (reader === undefined) return undefined;
    let total = 0;
    while (true) {
      const { done, value } = await (reader.read() as Promise<
        ReadableStreamDefaultReadValueResult<Uint8Array> | ReadableStreamDefaultReadDoneResult
      >);
      if (done) return total;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        return total;
      }
    }
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Runs each request under its request id (web's, when it sent a well-formed one, or a new one) and its own step totals. */
const underRequestId =
  (handle: (request: Request, ...rest: unknown[]) => Response | Promise<Response>) =>
  (request: Request, ...rest: unknown[]) =>
    withRequestId(requestIdOf(request.headers), () => withSteps(() => handle(request, ...rest)));

/**
 * The internal API with its request log, not yet listening. An upload waits up to `waitMs` for its turn, and its body
 * then has `bodyMs` to arrive.
 */
export function createServer(deps: InternalApiDeps, log: Logger, limits?: { waitMs?: number; bodyMs?: number }) {
  const uploads = createUploadPlaces(limits?.waitMs, limits?.bodyMs);
  const started = new WeakMap<Request, number>();
  const api = internalApi(deps, log);
  // Elysia 2 can omit `Context.route` for a static route. Log only a registered template, never an unknown path.
  const app = new Elysia()
    .wrap(underRequestId)
    // Around the whole request, so an answer, an error and a caller who left all give the place back.
    .wrap((handle) => async (request: Request, ...rest: unknown[]) => {
      try {
        return await handle(request, ...rest);
      } finally {
        uploads.giveBack(request);
      }
    })
    .onRequest(async (context) => {
      const { set, status } = context;
      let { request } = context;
      const begun = performance.now();
      started.set(request, begun);
      // Bun streams a body and Elysia reads it after this hook, so an upload that waits here holds none of it. Elysia
      // reads `context.request` (dist/adapter/web-standard/parse.mjs, 2.0.0-rc.6), so the one whose body ends in time
      // takes its place.
      if (endpointOf(request) === UPLOAD) {
        const placed = await uploads.take(request);
        if (placed === null) {
          set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
          return status(503, problem(503, "busy"));
        }
        request = placed;
        context.request = placed;
        started.set(placed, begun);
      }
      const cap = bodyCap(request);
      const length = await bodyLength(request, cap);
      if (length !== undefined && length > cap) {
        set.headers["content-type"] = PROBLEM_CONTENT_TYPE;
        return status(413, problem(413, "payload_too_large"));
      }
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
 * certificate (web, chat-door, plugin worker).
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
 * Seconds a connection may sit silent before Bun closes it, longer than the slowest route: a plugin worker's run waits
 * for the plugin's whole timeout and grace. A socket closed mid-run would have the worker run the event again.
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
 * taking requests on SIGTERM or SIGINT, letting those in flight finish. `onShutdown` ends the process's own work
 * then, and `stopWithinMs` is how long the whole stop may take (default: server-kit's).
 */
export function serve(
  app: AnyElysia,
  ready: () => Promise<boolean>,
  log: Logger,
  ports: { readonly api: number; readonly probe: number },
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
    probe = Bun.serve({ hostname: "127.0.0.1", port: ports.probe, fetch: probeAnswer(ready, tls?.cert, counts) });
  } catch (error) {
    log.error("http.listen_failed", { kind: error instanceof Error ? error.name : typeof error });
    process.exit(1);
  }
  const unwatch =
    tls === undefined ? undefined : watchCertificate(tls.cert, (count) => log.warn("tls.cert_expiring", { count }));
  const stop = async () => {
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
