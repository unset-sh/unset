// Starts the HTTP server for the internal API and writes one log line per response. The line holds the route
// template, never the raw path, so a handle or DID in a URL never reaches the log (shared/log).
import { requestIdOf, withRequestId } from "@unset-sh/server-kit";
import { Elysia } from "elysia";
import { SPACE_COPY_FILE_LENGTH } from "../modules/chat/model.ts";
import { MAX_UPLOAD_BYTES } from "../modules/images/model.ts";
import { pluginCallRoutes } from "../modules/plugin-calls/index.ts";
import { MAX_PREFERENCES_BODY_BYTES } from "../modules/preferences/model.ts";
import type { Logger } from "../shared/log/index.ts";
import { stepsField, withSteps } from "../shared/log/steps.ts";
import type { Plugins } from "../domains/plugins/index.ts";
import { type InternalApiDeps, internalApi } from "./internal-api.ts";
import { apiDocumentation } from "./openapi.ts";
import { PROBLEM_CONTENT_TYPE, problem } from "./problem.ts";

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

/**
 * Larger bodies: a picture upload (modules/images), preferences source overrides (modules/preferences), and the chat
 * door's key copy (modules/chat), a 5 MiB file in base64url beside its envelope. Bun's socket cap is the largest, so
 * each can arrive at all; the gate below holds every other route to MAX_REQUEST_BODY_BYTES.
 */
const LARGE_BODIES: Readonly<Record<string, number>> = {
  "PATCH /me/preferences": MAX_PREFERENCES_BODY_BYTES,
  "POST /me/images": MAX_UPLOAD_BYTES,
  "POST /chat-door/space-copies": SPACE_COPY_FILE_LENGTH + 8192,
};
const SOCKET_BODY_BYTES = MAX_UPLOAD_BYTES;

/** The largest body this request's route takes. */
function bodyCap(request: Request): number {
  return LARGE_BODIES[`${request.method} ${new URL(request.url).pathname}`] ?? MAX_REQUEST_BODY_BYTES;
}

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
      const { done, value } = await reader.read();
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

/** The internal API with its request log, not yet listening. */
export function createServer(deps: InternalApiDeps, log: Logger) {
  const started = new WeakMap<Request, number>();
  const api = internalApi(deps, log);
  // Elysia 2 can omit `Context.route` for a static route. Log only a registered template, never an unknown path.
  const app = new Elysia()
    .wrap(underRequestId)
    .onRequest(async ({ request, set, status }) => {
      started.set(request, performance.now());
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
 * GET /health in plain HTTP on 127.0.0.1 only, for the image's HEALTHCHECK: under mutual TLS a probe inside the
 * container has no client certificate, and must not be given web's. It answers nothing else, and nothing outside the
 * container reaches loopback.
 */
export function serveProbe(ready: InternalApiDeps["ready"], port: number) {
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

/** PEM text for the internal API's mutual TLS: backend's certificate and key, and the CA web's certificate is from. */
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
 * The plugin runner's listener (modules/plugin-calls), apart from the internal API's: TLS with the API's own server
 * certificate, so the runner verifies it is Core, but no client certificate, so the runner holds no key; the run token
 * on each call is its credential. Plain HTTP on loopback only in dev and test, as for the internal API.
 */
export function servePluginCalls(plugins: Pick<Plugins, "call">, port: number, log: Logger, tls?: InternalTls) {
  const started = new WeakMap<Request, number>();
  const app = new Elysia()
    .wrap(underRequestId)
    .onRequest(({ request }) => void started.set(request, performance.now()))
    .onAfterResponse(({ request, set }) => {
      const begun = started.get(request);
      log.info("plugin.call", {
        status: typeof set.status === "number" ? set.status : 200,
        ...(begun === undefined ? {} : { ms: Math.round(performance.now() - begun) }),
      });
    })
    .use(pluginCallRoutes(plugins));
  const listen =
    tls === undefined
      ? { hostname: "127.0.0.1", port, maxRequestBodySize: MAX_REQUEST_BODY_BYTES }
      : {
          hostname: "0.0.0.0",
          port,
          maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
          tls: { cert: tls.cert, key: tls.key },
        };
  return app.listen(listen);
}

/**
 * Listens on `port`, over mutual TLS when `tls` is given (plain HTTP only in dev and test, config.ts), and stops
 * taking requests on SIGTERM or SIGINT, letting those in flight finish.
 */
export function serve(
  deps: InternalApiDeps,
  log: Logger,
  ports: { readonly api: number; readonly probe: number },
  tls?: InternalTls,
  onShutdown?: () => Promise<void>,
) {
  const app = createServer(deps, log);
  let probe: ReturnType<typeof serveProbe> | undefined;
  try {
    app.listen(apiListen(ports.api, tls));
    probe = serveProbe(deps.ready, ports.probe);
  } catch (error) {
    log.error("http.listen_failed", { kind: error instanceof Error ? error.name : typeof error });
    process.exit(1);
  }
  let stopping: Promise<void> | undefined;
  const stop = () => {
    if (stopping) return;
    log.info("http.drain");
    // Start asynchronous housekeeping shutdown alongside HTTP drain, and observe failures from every
    // stop operation. The application owns these resources independently of Elysia's listener lifecycle.
    stopping = Promise.allSettled([
      Promise.resolve().then(() => onShutdown?.()),
      Promise.resolve().then(() => app.stop()),
      Promise.resolve().then(() => probe?.stop()),
    ]).then((results) => {
      for (const result of results) {
        if (result.status === "rejected") log.error("error", { reason: "shutdown" });
      }
    });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  return app;
}
