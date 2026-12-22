// The request gate of the web process: route policy, body limits, rate limits, session, deadline and CSP.
// The order and the reasons are in docs/site/running.md.
import { randomUUID } from "node:crypto";
import { isRedirect, type RequestEvent, redirect } from "@sveltejs/kit";
import type { Handle, HandleServerError, ServerInit } from "@sveltejs/kit/hooks";
import { building, dev } from "$app/env";
import { AppError, ERROR_CODES, messageForString, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services, startServices } from "#lib/server/compose.ts";
import {
  framedBySelf,
  narrowed,
  PLUGIN_FRAME_CACHE,
  PLUGIN_FRAME_CSP,
  withChatFrames,
  withFrameSource,
  zeroScriptCsp,
} from "#lib/server/http/csp.ts";
import { type ClientIp, createClientIpResolver, createEdgeRequestId } from "#lib/server/http/index.ts";
import { type PolicyName, refusalOf } from "#lib/server/http/limits/policies.ts";
import { limitFor, openedForOf, type PageGroup, type RoutePolicy } from "#lib/server/http/policy.ts";
import { refusalAction, refusalPage, wantsPage } from "#lib/server/http/refusal-page.ts";
import { policyOf } from "#lib/server/http/routes.ts";
import { config, markLogged, stylesheet } from "#lib/server/runtime.ts";
import { cookieValue, dropCookie, putCookie, SITE_PATH } from "#lib/server/sign-in/cookies.ts";
import { loginAttemptSigningKey, mintLoginAttempt, verifiedLoginAttempt } from "#lib/server/sign-in/login-attempt.ts";
import { themeOr } from "#lib/theme.ts";
import { accessOf, accessWords } from "#lib/accessibility.ts";
import { forgetSession, memberOf } from "#lib/server/sign-in/session.ts";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { emailGate, TERMS_PATH, termsGate, VERIFY_EMAIL_PATH } from "#lib/server/sign-in/email-gate.ts";
import { FRAME_SOURCES } from "#lib/embeds/providers.ts";
import { serverTiming, stepsField, timed } from "#lib/server/timing.ts";
import { methodField } from "#lib/server/log/index.ts";

/** SvelteKit's Origin check covers exactly these types, so refusing other POST bodies keeps every POST under it. */
const FORM_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data"]);
const UNTRUSTED_PEER_LOG_MS = 60_000;

const ZERO_SCRIPT = zeroScriptCsp(config.ORIGIN);
const edgeRequestId = createEdgeRequestId(config);

let untrustedLoggedAt = Number.NEGATIVE_INFINITY;
const clientIpOf = createClientIpResolver(config, () => {
  if (performance.now() - untrustedLoggedAt < UNTRUSTED_PEER_LOG_MS) return;
  untrustedLoggedAt = performance.now();
  services().log.warn("proxy.untrusted_peer", {});
});

/** The gate's refusals and their codes, so `handle` can answer a browser's document request with the page. */
const REFUSALS = new WeakMap<Response, string>();

function plain(status: number, code: string, headers: Record<string, string> = {}): Response {
  const response = new Response(`${code}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
  REFUSALS.set(response, code);
  return response;
}

/** Checks on the request itself, before anyone is identified: method, body type and declared size. */
function requestProblem(request: Request, policy: RoutePolicy): Response | undefined {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  if (request.method !== "POST") return plain(405, "http.method_not_allowed", { allow: "GET, HEAD, POST" });
  if (policy.maxBody === undefined) return plain(405, "http.method_not_allowed", { allow: "GET, HEAD" });
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!FORM_TYPES.has(type)) return plain(415, "http.unsupported_media_type");
  // A body with no declared length (chunked) is refused; BODY_SIZE_LIMIT still counts what is read.
  const length = Number(request.headers.get("content-length") ?? "NaN");
  if (!Number.isFinite(length) || length > policy.maxBody)
    return plain(413, "http.payload_too_large", { connection: "close" });
  return undefined;
}

const limitOf = (event: RequestEvent, policy: RoutePolicy): PolicyName =>
  limitFor(event.request.method, event.url, policy);

/** The key that signs `__Host-login_attempt`: `RATE_LIMIT_KEY` when set, else one this process keeps. */
function attemptKey(): Uint8Array {
  const configured = config.RATE_LIMIT_KEY;
  return loginAttemptSigningKey(configured === undefined ? undefined : Buffer.from(configured.reveal(), "utf8"));
}

/** The sign-in client id, or null when the cookie is missing, repeated or not one this key signed. */
const loginClientFrom = (header: string | null): string | null =>
  verifiedLoginAttempt(cookieValue(header, "attempt"), attemptKey());

async function limited(
  name: PolicyName,
  subject: { ip: ClientIp | null; client?: string | null } | { did: string },
): Promise<Response | undefined> {
  const verdict = await services().limiter.consume(name, subject);
  return verdict.ok ? undefined : plain(429, refusalOf(name), { "retry-after": String(verdict.retryAfterS) });
}

/** The gate, in order; a Response means the request stops there. */
const gate: Handle = async ({ event, resolve }) => {
  const policy = policyOf(event.route.id);
  if (policy === undefined) {
    services().log.error("error", { code: "internal.error", route: "/unlisted" }); // a route with no policy: refuse, never guess
    return plain(500, "internal.error");
  }
  const problem = requestProblem(event.request, policy);
  if (problem) return problem;
  // Socket mode has no per-address key (the peer is the proxy), so sign-in is counted by a cookie web mints; a
  // sign-in step without a valid one is refused before the limiter. Header mode keys by address.
  const name = limitOf(event, policy);
  const signInClient = config.TRUSTED_PROXY_MODE === "socket" && (name === "login" || policy.writeLimit === "login");
  const client = signInClient ? loginClientFrom(event.request.headers.get("cookie")) : undefined;
  if (signInClient && name === "login" && client === null) return plain(403, "login.attempt_missing");
  const ip = policy.probe ? null : clientIpOf(event.request.headers, event.getClientAddress());
  event.locals.clientIp = config.TRUSTED_PROXY_MODE === "header" ? ip : null;
  const byIp = policy.probe
    ? undefined
    : await timed("limit-route", () =>
        limited(name, {
          ip,
          ...(client !== undefined && name === "login" ? { client } : {}),
        }),
      );
  if (byIp) return byIp;
  if (client === null && event.request.method === "GET" && policy.writeLimit === "login") {
    // Each key is a fresh sign-in bucket, so handing them out has a limit of its own.
    const minting = await limited("loginKey", { ip });
    if (minting) return minting;
    putCookie(event.cookies, "attempt", mintLoginAttempt(attemptKey()));
  }
  return withDeadline(
    event,
    policy,
    async (deadline) =>
      (await sessionProblem(event, policy, deadline)) ??
      timed("resolve", () => resolve(event, { transformPageChunk: themed(policy, event) })).finally(() =>
        forgetSession(event.request),
      ),
  );
};

/**
 * Fills app.html's `%unset.theme%`, `%unset.scheme%` and `%unset.access%` from the theme and accessibility cookies.
 * Only a private page that varies on Cookie reads them, so a shared-cache page follows the device; a missing,
 * repeated or unknown theme means "system".
 */
function themed(policy: RoutePolicy, { request, cookies }: RequestEvent): (input: { html: string }) => string {
  const personal = policy.group === "app" || policy.session !== undefined;
  // Kit's cookie reader keeps only the first duplicate; clear an invalid choice so an action's cookies.set can replace it.
  if (
    personal &&
    cookies.get("__Host-theme") !== undefined &&
    cookieValue(request.headers.get("cookie"), "theme") === null
  ) {
    dropCookie(cookies, "theme");
  }
  return ({ html }) => {
    // Read at render time so a cookie an action just set is seen.
    const value = personal ? cookies.get("__Host-theme") : undefined;
    const theme = themeOr(value);
    const scheme = theme === "system" ? "light dark" : theme;
    const access = accessWords(accessOf(personal ? cookies.get("__Host-access") : undefined)).join(" ");
    return html.replace("%unset.theme%", theme).replace("%unset.scheme%", scheme).replace("%unset.access%", access);
  };
}

/**
 * The session part of the gate: who is asking, where a visitor or a member with an unconfirmed email goes, and the
 * member's own limit. A route whose policy reads no session never calls backend.
 */
async function sessionProblem(
  event: RequestEvent,
  policy: RoutePolicy,
  deadline: AbortSignal,
): Promise<Response | undefined> {
  if (policy.session === undefined) return undefined;
  const member = await timed("session", () => memberOf(event.request, event.cookies, deadline));
  if (member === undefined) {
    // SvelteKit's redirect keeps cookie changes and answers client-side navigation in the form its client expects.
    if (policy.session !== "optional") {
      // A form post's address may answer no GET, so only a page read is come back to.
      const back = event.url.pathname + event.url.search;
      if (event.request.method === "GET" && SITE_PATH.test(back)) putCookie(event.cookies, "next", back);
      // Only a session cookie the API refused means a sign-in ended; a first-time visitor has none.
      const ended = cookieValue(event.request.headers.get("cookie"), "session") !== null;
      redirect(303, ended ? withErrorParam("/login", "login.session_ended") : "/login");
    }
    return undefined;
  }
  // First, so another member's window changes nothing: it is not counted, sent on to a setup page, or read any further.
  if (policy.openedFor === true && event.request.method === "POST" && openedForOf(event.url) !== member.did) {
    return plain(409, "account.changed");
  }
  if (termsGate(policy, member.legal, AGREED_VERSIONS) === "terms") redirect(303, TERMS_PATH);
  if (emailGate(policy.session, member.email) === "verify") redirect(303, VERIFY_EMAIL_PATH);
  event.locals.member = member;
  return timed("limit-member", () => limited(limitOf(event, policy), { did: member.did }));
}

/** The route runs under its deadline; past it the visitor gets 503 and a late result is logged, never sent. */
async function withDeadline(
  event: RequestEvent,
  policy: RoutePolicy,
  run: (deadline: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const ms = policy.deadlineMs ?? config.REQUEST_DEADLINE_MS;
  const deadline = AbortSignal.timeout(ms);
  event.locals.deadline = deadline; // loads and actions pass it to every call they make
  const result = run(deadline);
  const timedOut = new Promise<"deadline">((done) =>
    deadline.addEventListener("abort", () => done("deadline"), { once: true }),
  );
  const outcome = await Promise.race([result, timedOut]);
  if (outcome !== "deadline") return outcome;
  const { log } = services();
  const route = event.route.id ?? "/unmatched";
  log.warn("http.deadline", { route, reqId: event.locals.reqId });
  result.then(
    () => log.warn("http.late_result", { route, reqId: event.locals.reqId }),
    () => log.warn("http.late_result", { route, reqId: event.locals.reqId }),
  );
  return plain(503, "http.deadline");
}

/** Builds every service before the first request, so a failure stops the process before server.ts listens. */
export const init: ServerInit = async () => {
  if (!building) await startServices();
};

/** What the gate answers for a caught error: a public catalog failure keeps its status and code, else 500. Only the code is sent. */
function caughtResponse(error: unknown): Response {
  if (error instanceof AppError && ERROR_CODES[error.code].public) return plain(error.status, error.code);
  return plain(500, "internal.error");
}

/**
 * The gate's outcome, an unexpected error as a code, and the group's headers, then the request's log line. server.ts
 * sets the headers every response carries.
 */
export const handle: Handle = async (input) => {
  const { event } = input;
  const started = performance.now();
  const given = event.request.headers.get("x-request-id") ?? undefined;
  event.locals.reqId = edgeRequestId(given, event.getClientAddress()) ?? randomUUID();
  event.locals.steps = [];
  if (event.request.method === "GET" || event.request.method === "HEAD") event.locals.reads = new Map();
  let status = 500;
  try {
    const response = await notModified(event.request, withoutFramework(await respond(input)));
    status = response.status;
    return response;
  } catch (error) {
    if (isRedirect(error)) status = error.status;
    throw error;
  } finally {
    markLogged(event.platform);
    services().log.info("http.request", {
      route: event.route.id ?? "/unmatched",
      ...methodField(event.request.method),
      status,
      ms: Math.round(performance.now() - started),
      reqId: event.locals.reqId,
      ...(event.locals.steps.length === 0 ? {} : { steps: stepsField(event.locals.steps) }),
    });
  }
};

/** SvelteKit marks page responses with `x-sveltekit-page`; it tells a visitor nothing they need, so it never leaves. */
function withoutFramework(response: Response): Response {
  response.headers.delete("x-sveltekit-page");
  return response;
}

/**
 * The page's 304, answered here: SvelteKit's own 304 keeps only a few of the 200's headers, so the stored page's CSP
 * and indexing decision would be lost, or replaced by server.ts's defaults (RFC 9111 §4.3.4 merges them into the
 * stored response, and a default CSP would block the page's stylesheet). This one carries every header of the 200.
 */
async function notModified(request: Request, response: Response): Promise<Response> {
  const etag = response.headers.get("etag");
  if (response.status !== 200 || etag === null) return response;
  const given = request.headers.get("if-none-match");
  if ((given?.startsWith('W/"') ? given.slice(2) : given) !== etag) return response;
  await response.body?.cancel();
  const headers = new Headers(response.headers);
  for (const name of ["content-type", "content-length", "content-encoding"]) headers.delete(name);
  return new Response(null, { status: 304, headers });
}

async function respond(input: Parameters<Handle>[0]): Promise<Response> {
  const { event } = input;
  let response: Response;
  try {
    response = await gate(input);
  } catch (error) {
    if (isRedirect(error)) throw error; // SvelteKit builds it; server.ts still gives it the headers
    services().log.logError(error);
    response = caughtResponse(error);
  }
  const policy = policyOf(event.route.id);
  const group = policy?.group ?? "static";
  // A page that reads the session may differ per browser even in the public group, so it is cached like an app page.
  const personal = policy?.session !== undefined;
  const refused = REFUSALS.get(response);
  // Both route and loaded content opt in. A failure, data request or unlisted route always stays out of search.
  response = new Response(response.body, response);
  const searchable =
    config.SEARCH_LISTING === "on" &&
    policy?.search === true &&
    event.locals.searchVisible === true &&
    !event.isDataRequest &&
    response.status === 200 &&
    response.headers.get("content-type")?.startsWith("text/html") === true;
  response.headers.set("x-robots-tag", searchable ? "index, follow, max-image-preview:large" : "noindex");
  if (refused !== undefined && wantsPage(event.request, event.isDataRequest)) {
    const styled = group === "app" || group === "public";
    response = refusalPage(
      refused,
      response.status,
      response.headers,
      event.locals.reqId,
      styled ? stylesheet() : undefined,
    );
    // The app group's fallback CSP (default-src 'none') would block the stylesheet, so use the public policy.
    if (styled) return withGroupHeaders(response, group, personal, event.isDataRequest, "public");
  } else if (refused !== undefined && event.request.headers.has("x-sveltekit-action")) {
    response = refusalAction(refused, response.status, response.headers);
  }
  const out = withGroupHeaders(response, group, personal, event.isDataRequest);
  if (event.locals.steps.length > 0) out.headers.set("server-timing", serverTiming(event.locals.steps));
  if (policy?.framable === true) {
    out.headers.set("content-security-policy", framedBySelf(out.headers.get("content-security-policy") ?? ""));
    out.headers.set("x-frame-options", "SAMEORIGIN");
  }
  if (policy?.pluginFrame === true) {
    out.headers.set("content-security-policy", PLUGIN_FRAME_CSP);
    out.headers.set("x-frame-options", "SAMEORIGIN");
    // A plugin page named by its hash is kept by the member's browser, unless this response also sets a cookie.
    const kept = response.headers.get("cache-control");
    if (kept === PLUGIN_FRAME_CACHE && !out.headers.has("set-cookie")) out.headers.set("cache-control", kept);
  }
  if (
    policy?.visitorCacheSeconds !== undefined &&
    event.request.method === "GET" &&
    !event.request.headers.has("cookie") &&
    !event.isDataRequest &&
    out.status === 200 &&
    out.headers.get("content-type")?.startsWith("text/html") === true &&
    !out.headers.has("set-cookie")
  ) {
    out.headers.set("cache-control", `public, max-age=${policy.visitorCacheSeconds}`);
  }
  return out;
}

/**
 * An `app` page keeps SvelteKit's CSP, narrowed; every other response gets its group's fixed one. App pages, pages
 * that read the session and any response that sets a cookie are private, never stored and vary on Cookie.
 */
function withGroupHeaders(
  response: Response,
  group: PageGroup,
  personal: boolean,
  dataRequest: boolean,
  cspGroup: PageGroup = group,
): Response {
  const out = new Response(response.body, response); // SvelteKit's own responses may have immutable headers
  const html = out.headers.get("content-type")?.startsWith("text/html") === true;
  // A 303 is not cacheable without explicit freshness (RFC 9110 §15.4.4); this keeps it so behind any cache.
  if (out.status >= 300 && out.status < 400 && !out.headers.has("cache-control")) {
    out.headers.set("cache-control", "no-store");
  }
  if (((group === "app" || personal) && (html || dataRequest)) || out.headers.has("set-cookie")) {
    out.headers.set("cache-control", "private, no-store");
    out.headers.append("vary", "Cookie");
  }
  const kit = out.headers.get("content-security-policy");
  out.headers.set("content-security-policy", kit !== null && group === "app" ? kitPolicy(kit) : ZERO_SCRIPT[cspGroup]);
  return out;
}

/**
 * SvelteKit's policy for a page that runs its client, narrowed to our paths ('self' stays under `vite dev`). The client
 * keeps its first page's policy across navigations, so every app page admits the frames any app page shows.
 */
const kitPolicy = (kit: string): string =>
  withFrameSource(
    dev ? withChatFrames(kit, config.ORIGIN, config.CHAT_ORIGIN) : narrowed(kit, config.ORIGIN, config.CHAT_ORIGIN),
    [...FRAME_SOURCES, `${config.ORIGIN}/plugins/`].join(" "),
  );

/**
 * An error a route did not answer itself, as the catalog text a page shows (kit's static error page prints the
 * message as given). SvelteKit's own errors are not logged; anything else is logged by code and class only.
 */
export const handleError: HandleServerError = (caught) => {
  const reqId = caught.event.locals.reqId;
  if (caught.kind === "framework" || caught.kind === "validation")
    return { message: messageOf(caught.error.status === 404 ? "http.not_found" : "http.bad_request"), reqId };
  if (caught.kind === "app") return { ...caught.error, message: messageForString(caught.error.message), reqId };
  services().log.logError(caught.error);
  return { message: messageOf("internal.error"), reqId };
};
