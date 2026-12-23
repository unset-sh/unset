// The web process's entry point, run with `bun server.ts`: adapter-node's custom server around the built `handler`.
// What every response needs lives here, including files and SvelteKit's early refusals: the host check and the security
// headers; a header the app sets itself replaces ours. The hook logs what reaches it; this file logs what it answers
// itself and the refusals SvelteKit sends before the hook. Settings load first and exit 78 when invalid.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { AGENT_BODY_MS, AGENT_PATHS, type AgentLane, MCP_PATH } from "./src/lib/server/agents/paths.ts";
import { BODY_CAP } from "./src/lib/server/http/body-cap.ts";
import {
  bootOrExit,
  exitOnConfigError,
  hstsHeader,
  MAX_REQUEST_BODY_BYTES,
  onProcessEvents,
} from "@unset-sh/server-kit";
import { schema } from "./src/lib/server/config/web.ts";
import { STATIC_CSP } from "./src/lib/server/http/csp.ts";
import {
  createEdgeRequestId,
  drain,
  HOOK_TIMEOUT_MS,
  hostAllowed,
  loopbackAlias,
  SECURITY_HEADERS,
} from "./src/lib/server/http/index.ts";
import { CALLER_GONE, createLogger, methodField } from "./src/lib/server/log/index.ts";
import { NOTE_KEY, type ProcessNote } from "./src/lib/server/note.ts";
import { DEFAULT_SHARE_IMAGE_PATH } from "./src/lib/server/seo.ts";

// The settings src/env.ts declares to SvelteKit too, read before its handler loads; refused, the process exits 78.
const config = bootOrExit(schema);
const log = createLogger({
  service: "web",
  commit: config.UNSET_COMMIT,
  env: config.UNSET_ENV,
  routeIds: new Set(AGENT_PATHS.keys()),
});
// Installed first: without it the runtime prints a raw error past the scrubbing logger, and a library message can
// carry a DID or handle. A rejection drains as SIGTERM does, then exits 1.
onProcessEvents(log, () => stopServing(), { graceMs: config.SHUTDOWN_GRACE_MS + HOOK_TIMEOUT_MS + 1_000 });
/** How long a request's line and headers may take. */
const HEAD_MS = 10_000;
/** How often the connections are looked at for that. */
const LOOK_MS = 2_000;
/** How long the rest of a body may still arrive once its request was answered. */
const REST_MS = 5_000;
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

const note: ProcessNote = { logged: new WeakSet(), shutdown: { draining: [], close: [] } };
(globalThis as Record<symbol, unknown>)[NOTE_KEY] = note;

// adapter-node reads BODY_SIZE_LIMIT when its handler loads (adapter-node src/handler.js): the cap on any request body,
// the largest route's maxBody (body-cap.ts says why), which the route table owns. ORIGIN comes from the environment.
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
note.stylesheet = await buildStylesheet();

/**
 * Set before the handler, so the files adapter-node serves and the refusals that never reach the hook carry them too.
 * The hook sets each page's own CSP and indexing decision (hooks.server.ts), which replace these. Every response
 * starts noindex; the fixed brand image has a separate explicit opt-in below.
 */
const BASE_HEADERS = {
  "content-security-policy": STATIC_CSP,
  ...SECURITY_HEADERS,
  "strict-transport-security": hstsHeader(config),
  "x-robots-tag": "noindex",
};

const pathOf = (req: IncomingMessage): string => (req.url ?? "").split("?")[0] ?? "";
const isProbe = (req: IncomingMessage) => pathOf(req) === "/health";

/** The request's host, lowercase and without its port; undefined when absent or malformed. */
function hostOf(req: IncomingMessage): string | undefined {
  const raw = req.headers.host;
  if (raw === undefined || raw === "" || !URL.canParse(`http://${raw}`)) return undefined;
  return new URL(`http://${raw}`).hostname.toLowerCase();
}

/** How much of a refused body is still read, and for how long, before the connection closes. */
const REFUSED_BODY_BYTES = 4 * 1024 * 1024;
const REFUSED_BODY_MS = 5_000;

/**
 * Answers `status`, then reads on for a while and throws it away: a connection closed on a caller who is still sending
 * loses them the answer.
 */
async function refuseBody(req: IncomingMessage, res: ServerResponse, status: 403 | 413, code: string): Promise<void> {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" });
  res.write(`${code}\n`);
  await new Promise<void>((done) => {
    let left = REFUSED_BODY_BYTES;
    const late = setTimeout(done, REFUSED_BODY_MS);
    req.on("data", (chunk: Buffer) => (left -= chunk.length) < 0 && done());
    for (const over of ["end", "error", "close"]) req.once(over, done);
    req.resume();
    res.once("close", () => clearTimeout(late));
  });
  res.end();
}

/**
 * An agent's protocol call (src/lib/server/agents/lane.ts), outside SvelteKit: the body is read up to
 * MAX_REQUEST_BODY_BYTES and for AGENT_BODY_MS, and the answer streams back, as an MCP answer may be an event stream.
 */
async function agentCall(req: IncomingMessage, res: ServerResponse, lane: AgentLane, reqId: string): Promise<void> {
  // A page of another site, or one that rebinds its name to ours: MCP 2025-11-25, basic/transports, Security Warning.
  if (pathOf(req) === MCP_PATH && req.headers.origin !== undefined && req.headers.origin !== config.ORIGIN)
    return refuseBody(req, res, 403, "http.forbidden_origin");
  const chunks: Buffer[] = [];
  let size = 0;
  const late = Promise.withResolvers<"late">();
  const timer = setTimeout(() => late.resolve("late"), AGENT_BODY_MS);
  res.once("close", () => clearTimeout(timer));
  // Leaving this loop keeps the request open, which its default would close.
  const parts = (req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
  for (;;) {
    const part = await Promise.race([parts.next(), late.promise]);
    if (part === "late") {
      res.writeHead(408, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end("http.request_timeout\n");
      return;
    }
    if (part.done === true) break;
    const chunk = part.value;
    size += chunk.length;
    if (size > MAX_REQUEST_BODY_BYTES) {
      await parts.return?.();
      return refuseBody(req, res, 413, "http.payload_too_large");
    }
    chunks.push(chunk);
  }
  clearTimeout(timer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, one);
  }
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks);
  // An agent that leaves stops its call to the API.
  const left = new AbortController();
  res.once("close", () => left.abort());
  const answer = await lane(
    new Request(new URL(req.url ?? "/", config.ORIGIN), {
      method,
      headers,
      signal: left.signal,
      ...(body ? { body } : {}),
    }),
    req.socket.remoteAddress,
    reqId,
  );
  if (res.destroyed) return;
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  const reader = answer.body?.getReader();
  for (let part = await reader?.read(); part !== undefined && !part.done; part = await reader?.read()) {
    if (!res.write(part.value)) await Promise.race([once(res, "drain"), once(res, "close")]);
    if (res.destroyed) return;
  }
  res.end();
}

let inFlight = 0;
const edgeRequestId = createEdgeRequestId(config);

/** The edge's request id from a trusted peer, else a new one. */
function requestIdOf(req: IncomingMessage): string {
  const given = req.headers["x-request-id"];
  return edgeRequestId(typeof given === "string" ? given : undefined, req.socket.remoteAddress) ?? randomUUID();
}

function logLine(req: IncomingMessage, res: ServerResponse, route: string, started: number, reqId: string): void {
  log.info("http.request", {
    route,
    ...methodField(req.method),
    status: res.headersSent ? res.statusCode : CALLER_GONE,
    ms: Math.round(performance.now() - started),
    reqId,
  });
}

/** A response this file answers itself gets its log line once sent; returns the request id it carries. */
function answered(req: IncomingMessage, res: ServerResponse, route: string): string {
  const started = performance.now();
  const reqId = requestIdOf(req);
  res.once("close", () => logLine(req, res, route, started, reqId));
  return reqId;
}

/**
 * A refusal SvelteKit sends before the hook (its Origin check's 403, adapter-node's 400) gets a line here; a file or
 * anything the hook logged does not.
 */
function refusedBeforeHook(req: IncomingMessage, res: ServerResponse): void {
  const started = performance.now();
  res.once("close", () => {
    if (res.statusCode >= 400 && !note.logged.has(req)) logLine(req, res, "/unrouted", started, requestIdOf(req));
  });
}

function serve(req: IncomingMessage, res: ServerResponse): void {
  inFlight += 1;
  res.once("close", () => (inFlight -= 1));
  // SvelteKit reads on after an answer given before the whole body was here: a refusal, or the route's deadline. It
  // keeps the connection for the next request, and a body that never ends would keep it for minutes.
  res.once("finish", () => {
    if (!req.complete) setTimeout(() => req.complete || req.socket.destroy(), REST_MS).unref();
  });
  for (const [name, value] of Object.entries(BASE_HEADERS)) res.setHeader(name, value);
  if (!isProbe(req)) {
    const host = hostOf(req);
    if (host === undefined || !hostAllowed(host, config.HTTP_ALLOWED_HOSTS)) {
      answered(req, res, "/unrouted");
      res.writeHead(host === undefined ? 400 : 421, { "content-type": "text/plain; charset=utf-8" });
      res.end(host === undefined ? "http.bad_request\n" : "http.misdirected\n");
      return;
    }
    const alias = loopbackAlias(host, config.ORIGIN, req.url ?? "/");
    if (alias !== undefined) {
      answered(req, res, "/unrouted");
      res.writeHead(307, { location: alias }).end();
      return;
    }
  }
  // This fixed identity asset has no member data. A range request is left out: past the file's end it is a 416.
  if (
    config.SEARCH_LISTING === "on" &&
    pathOf(req) === DEFAULT_SHARE_IMAGE_PATH &&
    (req.method === "GET" || req.method === "HEAD") &&
    req.headers.range === undefined
  ) {
    res.setHeader("x-robots-tag", "index, follow, max-image-preview:large");
  }
  if (AGENT_PATHS.has(pathOf(req))) {
    const reqId = answered(req, res, pathOf(req));
    // Never on to SvelteKit: its answer there would be a page, or its Origin check's refusal.
    if (note.agentLane === undefined) {
      res.writeHead(503, { "content-type": "text/plain; charset=utf-8" }).end("service.unavailable\n");
      return;
    }
    void agentCall(req, res, note.agentLane, reqId).catch((error: unknown) => {
      if (res.destroyed) return; // the agent left, which ends its call
      log.logError(error);
      // Cut off, so the agent does not take the part it has for the whole answer.
      if (res.headersSent) return void res.destroy();
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end();
    });
    return;
  }
  refusedBeforeHook(req, res);
  handler(req, res, () => res.writeHead(404).end("http.not_found\n"));
}

// Bun ends a connection whose headers take longer when it next looks (node:http; a minute and 30 s by default).
const server = createServer({ headersTimeout: HEAD_MS, connectionsCheckingInterval: LOOK_MS }, serve);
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
