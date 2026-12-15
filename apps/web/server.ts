// The web process's entry point, run with `bun server.ts`: adapter-node's custom server around the built `handler`.
// What every response needs lives here, including files and SvelteKit's early refusals: the host check, the security
// headers and the log line; a header the app sets itself replaces ours. Settings load first and exit 78 when invalid.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { AGENT_MAX_BODY, AGENT_PATHS, type AgentLane } from "./src/lib/server/agents/paths.ts";
import { BODY_CAP } from "./src/lib/server/http/body-cap.ts";
import { ConfigError, exitOnConfigError, hstsHeader, onProcessEvents } from "@unset-sh/server-kit";
import { readVariables } from "./src/lib/server/config/env-vars.ts";
import { schema, webConfig } from "./src/lib/server/config/web.ts";
import { STATIC_CSP } from "./src/lib/server/http/csp.ts";
import {
  createEdgeRequestId,
  drain,
  HOOK_TIMEOUT_MS,
  hostAllowed,
  loopbackAlias,
  SECURITY_HEADERS,
} from "./src/lib/server/http/index.ts";
import { createLogger, type LogFields } from "./src/lib/server/log/index.ts";
import { NOTE_KEY, type ProcessNote, type RequestNote } from "./src/lib/server/note.ts";
import { createValkeyBuckets } from "./src/lib/server/valkey/buckets.ts";
import { DEFAULT_SHARE_IMAGE_PATH } from "./src/lib/server/seo.ts";
import { stepsField } from "./src/lib/server/timing.ts";

const config = settingsOrExit();
const routeIds = new Set<string>();
const log = createLogger({ service: "web", commit: config.UNSET_COMMIT, env: config.UNSET_ENV, routeIds });
// Installed first: without it the runtime prints a raw error past the scrubbing logger, and a library message can
// carry a DID or handle. A rejection drains as SIGTERM does, then exits 1.
onProcessEvents(log, () => stopServing(), { graceMs: config.SHUTDOWN_GRACE_MS + HOOK_TIMEOUT_MS + 1_000 });
/** The settings src/env.ts declares, read before the handler checks them too; refused, the process exits 78. */
function settingsOrExit() {
  try {
    return webConfig(readVariables(schema.fields, process.env));
  } catch (error) {
    if (error instanceof ConfigError) return exitOnConfigError(error);
    process.stderr.write(`${JSON.stringify({ event: "config.load_failed" })}\n`);
    return process.exit(1);
  }
}

/** The path SvelteKit's build stylesheet is served at, kept only in the form the build writes it. */
const BUILD_STYLESHEET = /^_app\/immutable\/assets\/[\w.-]+\.css$/;

/**
 * The app's stylesheet for the gate's refusal page. Under bundleStrategy "split" the manifest lists none for the
 * client, so it is read from the root layout's node 0 (which needs the handler loaded first). Without it the page
 * is plain; gate.test.ts checks the built server has it.
 */
async function buildStylesheet(): Promise<string | undefined> {
  try {
    const { manifest } = await import("#kit/manifest");
    const sheets = (await manifest?.nodes?.[0]?.())?.stylesheets;
    const first: unknown = Array.isArray(sheets) ? sheets[0] : undefined;
    return typeof first === "string" && BUILD_STYLESHEET.test(first) ? `/${first}` : undefined;
  } catch {
    // Any shape the manifest or node 0 takes, thrown or rejected, only leaves the refusal page plain.
    return undefined;
  }
}

/**
 * The shared rate-limit store (config/web.ts VALKEY_URL). Its first connection gets VALKEY_TIMEOUT_MS before the handler
 * loads; a store that is down never stops the start: the gate limits from process memory until it answers.
 */
const valkey =
  config.VALKEY_URL === undefined || config.VALKEY_PASSWORD === undefined
    ? undefined
    : createValkeyBuckets({
        url: config.VALKEY_URL,
        username: config.VALKEY_USER,
        password: config.VALKEY_PASSWORD.reveal(),
        ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
        timeoutMs: config.VALKEY_TIMEOUT_MS,
      });
await valkey?.ready();

const note: ProcessNote = {
  requests: new AsyncLocalStorage<RequestNote>(),
  shutdown: { draining: [], close: valkey ? [() => Promise.resolve(valkey.close())] : [] },
  ...(valkey ? { sharedBuckets: valkey } : {}),
};
(globalThis as Record<symbol, unknown>)[NOTE_KEY] = note;

// adapter-node reads these when its handler loads (adapter-node files/env.js): the origin for the request URL and
// SvelteKit's Origin check, and the cap on any request body, the largest route's maxBody (body-cap.ts says why).
// Ours come from config and the route table, never from the environment raw.
process.env.ORIGIN = config.PUBLIC_ORIGIN;
process.env.BODY_SIZE_LIMIT = String(BODY_CAP);

/**
 * Loaded after the note is published; `#kit/handler` is the build's handler.js (package.json "imports", typed by
 * kit-handler.d.ts so the type checker does not walk the build output). Loading it runs the `init` hook, which builds
 * the services: a connection budget the role cannot hold is a ConfigError (exit 78), and any other failure is logged
 * by class only (SE-7) and exits 1 before we listen.
 */
const { handler } = await import("#kit/handler").catch((error: unknown): never => {
  try {
    exitOnConfigError(error);
  } catch {
    log.logError(error);
  }
  process.exit(1);
});
// Kit 3.2.0 src/core/generate_manifest/index.js emits routes[].id, including groups and parameter names.
// Read only these build-time IDs before listening; raw request paths never enter the trusted set.
const { manifest } = await import("#kit/manifest");
for (const route of manifest?.routes ?? []) routeIds.add(route.id);
for (const path of AGENT_PATHS.keys()) routeIds.add(path);
note.stylesheet = await buildStylesheet();

/**
 * Every response starts noindex. Only a successful public page explicitly approved by hooks.server.ts may replace
 * it when SEARCH_LISTING is on. The fixed brand image has a separate explicit opt-in below; other files, redirects
 * and refusals that bypass the hook remain excluded.
 */
const BASE_HEADERS = {
  "content-security-policy": STATIC_CSP,
  ...SECURITY_HEADERS,
  "strict-transport-security": hstsHeader(config),
  "x-robots-tag": "noindex",
};

const METHODS: readonly NonNullable<LogFields["method"]>[] = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
];
const methodField = (method = ""): Pick<LogFields, "method"> => {
  const known = METHODS.find((m) => m === method);
  return known === undefined ? {} : { method: known };
};

const pathOf = (req: IncomingMessage): string => (req.url ?? "").split("?")[0] ?? "";
const isProbe = (req: IncomingMessage) => pathOf(req) === "/health";

/**
 * A page's data address: SvelteKit answers `<page>/__data.json` for every page route, whatever `csr` says. It is never
 * a search result, so every answer there says noindex: the page's own load may not run for it.
 */
const DATA_SUFFIXES = ["/__data.json", ".html__data.json"];
const isDataAddress = (req: IncomingMessage) => DATA_SUFFIXES.some((suffix) => pathOf(req).endsWith(suffix));

/** The request's host, lowercase and without its port; undefined when absent or malformed. */
function hostOf(req: IncomingMessage): string | undefined {
  const raw = req.headers.host;
  if (raw === undefined || raw === "" || !URL.canParse(`http://${raw}`)) return undefined;
  return new URL(`http://${raw}`).hostname.toLowerCase();
}

/** SvelteKit marks page responses with `x-sveltekit-page`; it tells a visitor nothing they need, so it never leaves. */
function hideFramework(res: ServerResponse): void {
  const setHeader = res.setHeader.bind(res);
  res.setHeader = (name, value) => (name.toLowerCase() === "x-sveltekit-page" ? res : setHeader(name, value));
}

/**
 * A 304 carries no CSP. SvelteKit builds it after the hook from a fixed list of the 200's headers, so a static CSP
 * would show through and, merged into the stored response (RFC 9111 §4.3.4), block the page's stylesheet and fonts.
 */
function keepStoredCsp(res: ServerResponse, request: RequestNote): void {
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
  res.writeHead = (status: number, ...rest: unknown[]) => {
    if (status >= 300 && status !== 304) res.setHeader("x-robots-tag", "noindex");
    if (status === 304) {
      res.removeHeader("content-security-policy");
      // Kit filters page headers on 304; send the current indexing decision so a setting change takes effect.
      if (config.SEARCH_LISTING === "on" && request.searchVisible === true) {
        res.setHeader("x-robots-tag", "index, follow, max-image-preview:large");
      }
    }
    return writeHead(status, ...rest);
  };
}

/**
 * An agent's protocol call (src/lib/server/agents/lane.ts), outside SvelteKit: the body is read up to AGENT_MAX_BODY,
 * and the answer streams back, as an MCP answer may be an event stream.
 */
async function agentCall(req: IncomingMessage, res: ServerResponse, lane: AgentLane): Promise<void> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > AGENT_MAX_BODY) {
      res
        .writeHead(413, { "content-type": "text/plain; charset=utf-8", connection: "close" })
        .end("http.payload_too_large\n");
      return;
    }
    chunks.push(chunk);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, one);
  }
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks);
  const answer = await lane(
    new Request(new URL(req.url ?? "/", config.PUBLIC_ORIGIN), { method, headers, ...(body ? { body } : {}) }),
    req.socket.remoteAddress,
  );
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  const reader = answer.body?.getReader();
  res.once("close", () => void reader?.cancel().catch(() => undefined));
  for (let part = await reader?.read(); part !== undefined && !part.done; part = await reader?.read()) {
    if (!res.write(part.value)) await Promise.race([once(res, "drain"), once(res, "close")]);
    if (res.destroyed) return;
  }
  res.end();
}

let inFlight = 0;
const edgeRequestId = createEdgeRequestId(config);

function serve(req: IncomingMessage, res: ServerResponse): void {
  const started = performance.now();
  const given = req.headers["x-request-id"];
  const request: RequestNote = {
    reqId: edgeRequestId(typeof given === "string" ? given : undefined, req.socket.remoteAddress) ?? randomUUID(),
  };
  inFlight += 1;
  res.on("close", () => {
    inFlight -= 1;
    // The hook names the route it handled; anything else is a file or a refusal SvelteKit sent before the hook.
    log.info("http.request", {
      route: request.route ?? "/unrouted",
      ...methodField(req.method),
      status: res.statusCode,
      ms: Math.round(performance.now() - started),
      reqId: request.reqId,
      ...(request.steps === undefined ? {} : { steps: stepsField(request.steps) }),
    });
  });
  for (const [name, value] of Object.entries(BASE_HEADERS)) res.setHeader(name, value);
  // This fixed identity asset has no member data. Errors below reset this permission in writeHead.
  if (
    config.SEARCH_LISTING === "on" &&
    pathOf(req) === DEFAULT_SHARE_IMAGE_PATH &&
    (req.method === "GET" || req.method === "HEAD")
  ) {
    res.setHeader("x-robots-tag", "index, follow, max-image-preview:large");
  }
  if (isDataAddress(req)) res.setHeader("x-robots-tag", "noindex");
  hideFramework(res);
  keepStoredCsp(res, request);
  if (!isProbe(req)) {
    const host = hostOf(req);
    if (host === undefined || !hostAllowed(host, config.HTTP_ALLOWED_HOSTS)) {
      res.writeHead(host === undefined ? 400 : 421, { "content-type": "text/plain; charset=utf-8" });
      res.end(host === undefined ? "http.bad_request\n" : "http.misdirected\n");
      return;
    }
    const alias = loopbackAlias(host, config.PUBLIC_ORIGIN, req.url ?? "/");
    if (alias !== undefined) {
      res.writeHead(307, { location: alias }).end();
      return;
    }
  }
  const lane = note.agentLane;
  if (lane !== undefined && AGENT_PATHS.has(pathOf(req))) {
    request.route = pathOf(req);
    void note.requests.run(request, () =>
      agentCall(req, res, lane).catch((error: unknown) => {
        log.logError(error);
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end();
      }),
    );
    return;
  }
  note.requests.run(request, () => handler(req, res, () => res.writeHead(404).end("http.not_found\n")));
}

const server = createServer(serve);
server.once("error", () => {
  log.error("http.listen_failed", { kind: "listen" });
  process.exit(1);
});
server.listen(config.LISTEN_PORT, config.LISTEN_HOST);

async function stopServing(): Promise<0 | 1> {
  log.info("http.drain", { phase: "start" });
  for (const step of note.shutdown.draining) step();
  const code = await drain(server, {
    graceMs: config.SHUTDOWN_GRACE_MS,
    inFlight: () => inFlight,
    hooks: note.shutdown.close,
  });
  log.info("http.drain", { phase: code === 0 ? "done" : "timeout" });
  return code;
}
