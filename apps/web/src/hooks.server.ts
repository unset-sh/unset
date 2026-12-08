// The request gate of the web process.
// SvelteKit keeps its own Origin check on form posts (it runs before this hook; kit 3.2.0 src/runtime/server/respond.js)
// and the body cap (adapter-node BODY_SIZE_LIMIT, set by server.ts). server.ts does what every response needs, files
// and SvelteKit's early refusals included: the host check, the base headers, the log line and the drain. This hook
// adds, in order: the route's policy (none = refused), form-only bodies, the body size, the client address and its
// limit, then under the route's deadline the session and the member's limit, the route, and last the response's CSP:
// SvelteKit's own, narrowed, on an app page; the group's fixed one on everything else. Every check fails closed. Kit
// docs: https://svelte.dev/docs/kit/hooks (3.2.0).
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
  withImageSource,
  zeroScriptCsp,
} from "#lib/server/http/csp.ts";
import { type ClientIp, createClientIpResolver } from "#lib/server/http/index.ts";
import { type PolicyName, refusalOf } from "#lib/server/http/limits/policies.ts";
import { limitFor, type PageGroup, type RoutePolicy } from "#lib/server/http/policy.ts";
import { refusalAction, refusalPage, wantsPage } from "#lib/server/http/refusal-page.ts";
import { policyOf } from "#lib/server/http/route-table.ts";
import { config, requestNote, stylesheet } from "#lib/server/runtime.ts";
import { cookieValue, dropCookie, putCookie, SITE_PATH } from "#lib/server/sign-in/cookies.ts";
import { loginAttemptSigningKey, mintLoginAttempt, verifiedLoginAttempt } from "#lib/server/sign-in/login-attempt.ts";
import { themeOr } from "#lib/theme.ts";
import { accessOf, accessWords } from "#lib/accessibility.ts";
import { memberOf } from "#lib/server/sign-in/session.ts";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { emailGate, TERMS_PATH, termsGate, VERIFY_EMAIL_PATH } from "#lib/server/sign-in/email-gate.ts";
import { FRAME_SOURCES } from "#lib/embeds/providers.ts";

/** Only these bodies are accepted. SvelteKit's Origin check covers exactly the form types, so refusing every other
 * type here puts every POST under that check. */
const FORM_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data"]);
const UNTRUSTED_PEER_LOG_MS = 60_000;

const ZERO_SCRIPT = zeroScriptCsp(config.PUBLIC_ORIGIN);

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

/**
 * The key that signs `__Host-login_attempt`. Scaled web already shares `RATE_LIMIT_KEY`; one process keeps its own.
 * Revealed only here, where the signature is made and checked, and never logged.
 */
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
    services().log.error("error", { code: "internal.error", route: "/unlisted" }); // a route with no policy.ts: refuse, never guess
    return plain(500, "internal.error");
  }
  const problem = requestProblem(event.request, policy);
  if (problem) return problem;
  // Socket mode has no per-address key: the peer is the proxy, and a forwarding header is not a client. Sign-in
  // counts a cookie web mints and checks. The sign-in form (GET /login, a page-limit request) hands one to a visitor
  // that has none, so a person already holds a key when they post. A sign-in step with no valid cookie is refused here,
  // before the limiter, so cookieless requests take nothing from the shared sign-in budget. Header mode keys by address.
  const name = limitOf(event, policy);
  const signInClient = config.TRUSTED_PROXY_MODE === "socket" && (name === "login" || policy.writeLimit === "login");
  const client = signInClient ? loginClientFrom(event.request.headers.get("cookie")) : undefined;
  if (signInClient && name === "login" && client === null) return plain(403, "login.attempt_missing");
  const byIp = policy.probe
    ? undefined
    : await limited(name, {
        ip: clientIpOf(event.request.headers, event.getClientAddress()),
        ...(client !== undefined && name === "login" ? { client } : {}),
      });
  if (byIp) return byIp;
  if (client === null && event.request.method === "GET" && policy.writeLimit === "login") {
    // Each key is a fresh sign-in bucket, so handing them out has a limit of its own.
    const minting = await limited("loginKey", { ip: clientIpOf(event.request.headers, event.getClientAddress()) });
    if (minting) return minting;
    putCookie(event.cookies, "attempt", mintLoginAttempt(attemptKey()));
  }
  return withDeadline(
    event,
    policy,
    async (deadline) =>
      (await sessionProblem(event, policy, deadline)) ?? resolve(event, { transformPageChunk: themed(policy, event) }),
  );
};

/**
 * Fills app.html's `%unset.theme%` (the html element's data-theme) and `%unset.scheme%` (the color-scheme meta) with the member's theme
 * (Settings › Appearance), and `%unset.access%` (data-access) with their accessibility choices (Settings › Accessibility), with SvelteKit's `transformPageChunk` (kit 3.2.0,
 * https://svelte.dev/docs/kit/hooks#Server-hooks-handle). Only a page that is private and varies on Cookie reads the
 * cookie (an `app` page, or one that reads the session; withGroupHeaders), so a page a shared cache may keep always
 * follows the device. Only "dark", "light" or "system" reaches the HTML: a cookie that is missing, repeated or anything
 * else means system.
 */
function themed(policy: RoutePolicy, { request, cookies }: RequestEvent): (input: { html: string }) => string {
  const personal = policy.group === "app" || policy.session !== undefined;
  // Kit's cookie reader keeps only the first duplicate. Clear an invalid incoming choice before the action, so
  // its cookies.set can replace it; shared-cache pages neither read nor change this personal preference.
  if (
    personal &&
    cookies.get("__Host-theme") !== undefined &&
    cookieValue(request.headers.get("cookie"), "theme") === null
  ) {
    dropCookie(cookies, "theme");
  }
  return ({ html }) => {
    // Actions run inside resolve. Read their updated cookie now, when Kit renders the document, not before them.
    const value = personal ? cookies.get("__Host-theme") : undefined;
    const theme = themeOr(value);
    const scheme = theme === "system" ? "light dark" : theme;
    const access = accessWords(accessOf(personal ? cookies.get("__Host-access") : undefined)).join(" ");
    return html.replace("%unset.theme%", theme).replace("%unset.scheme%", scheme).replace("%unset.access%", access);
  };
}

/**
 * The session part of the gate: who is asking, where a visitor goes, where a member whose email is not confirmed
 * goes (sign-in/email-gate.ts), and the member's own limit, so one member cannot spend a page's budget from many
 * addresses. A route whose policy reads no session never calls backend, and its bytes never depend on the cookie.
 */
async function sessionProblem(
  event: RequestEvent,
  policy: RoutePolicy,
  deadline: AbortSignal,
): Promise<Response | undefined> {
  if (policy.session === undefined) return undefined;
  const member = await memberOf(event.request, event.cookies, deadline);
  if (member === undefined) {
    // SvelteKit's redirect keeps the cookie changes (a cleared stale cookie) and answers a client-side navigation in
    // the form its client expects (kit 3.2.0 src/runtime/server/respond.js).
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
  if (termsGate(policy.session, member.legal, AGREED_VERSIONS) === "terms") redirect(303, TERMS_PATH);
  if (emailGate(policy.session, member.email) === "verify") redirect(303, VERIFY_EMAIL_PATH);
  event.locals.member = member;
  return limited(limitOf(event, policy), { did: member.did });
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

/**
 * Builds every service before the first request: adapter-node awaits this while its handler is imported, so a failure
 * stops the process before server.ts listens (kit 3.2.0 src/runtime/server/instance.js `init`;
 * https://svelte.dev/docs/kit/hooks#Shared-hooks-init). Not while building.
 */
export const init: ServerInit = () => {
  if (!building) startServices();
};

/**
 * What the gate answers for an error it caught: a catalog failure a page may show (a deadline: 503) keeps its own
 * status and code, so the visitor is told to try again; anything else is 500 internal.error. Only the code is sent,
 * never the error's message or cause.
 */
function caughtResponse(error: unknown): Response {
  if (error instanceof AppError && ERROR_CODES[error.code].public) return plain(error.status, error.code);
  return plain(500, "internal.error");
}

/** The gate's outcome, an unexpected error as a code, and the group's CSP. server.ts writes the log line. */
export const handle: Handle = async (input) => {
  const { event } = input;
  const note = requestNote() ?? { reqId: randomUUID() };
  note.route = event.route.id ?? "/unmatched";
  event.locals.reqId = note.reqId;
  let response: Response;
  try {
    response = await gate(input);
  } catch (error) {
    if (isRedirect(error)) throw error; // SvelteKit builds it; server.ts still gives it the headers and the log line
    services().log.logError(error);
    response = caughtResponse(error);
  }
  const policy = policyOf(event.route.id);
  const group = policy?.group ?? "static";
  // A page that reads the session may differ per browser even in the public group (the shell shows a member's own
  // controls), so it is cached like an app page.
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
  note.searchVisible = searchable;
  if (refused !== undefined && wantsPage(event.request, event.isDataRequest)) {
    const styled = group === "app" || group === "public";
    response = refusalPage(refused, response.status, response.headers, styled ? stylesheet() : undefined);
    // A styled refusal page runs no script and loads only the build's styles and our fonts: the public policy. The app
    // group's fallback (default-src 'none') would block its stylesheet.
    if (styled) return withGroupHeaders(response, group, personal, event.isDataRequest, "public");
  } else if (refused !== undefined && event.request.headers.has("x-sveltekit-action")) {
    response = refusalAction(refused, response.status, response.headers);
  }
  const out = withGroupHeaders(response, group, personal, event.isDataRequest);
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
  if (event.locals.remotePictures === true && group === "app") {
    const csp = out.headers.get("content-security-policy") ?? "";
    out.headers.set("content-security-policy", withImageSource(csp, "https:"));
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
  if (policy?.pluginHost === true) {
    const csp = out.headers.get("content-security-policy") ?? "";
    out.headers.set("content-security-policy", withFrameSource(csp, `${config.PUBLIC_ORIGIN}/plugins/`));
  }
  if (policy?.embedHost === true && group === "app") {
    const csp = out.headers.get("content-security-policy") ?? "";
    out.headers.set("content-security-policy", withFrameSource(csp, FRAME_SOURCES.join(" ")));
  }
  return out;
};

/**
 * An `app` page keeps SvelteKit's CSP, narrowed to our paths; every other response gets its group's fixed one. An
 * `app` page, and the data its client loads (__data.json), may differ per member, so it is private, never stored and
 * varies on Cookie. So is a page of any group whose route reads the session (`personal`), and any response that sets
 * a cookie, whatever the page asked for.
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
  // A redirect is never stored (a 303 is not cacheable without explicit freshness anyway, RFC 9110 §15.4.4; this
  // keeps it so behind any cache).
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
 * SvelteKit's own policy for a page that runs its client, narrowed to our paths. Under `vite dev` Vite serves files
 * from other paths, so 'self' stays.
 */
const kitPolicy = (kit: string): string =>
  dev
    ? withChatFrames(kit, config.PUBLIC_ORIGIN, config.CHAT_ORIGIN)
    : narrowed(kit, config.PUBLIC_ORIGIN, config.CHAT_ORIGIN);

/**
 * An error a route did not answer itself, as the text a page shows: kit's static error page (a +server route's
 * refusal) prints the message as given, so it is the catalog text, never the code. SvelteKit's own (a 404, a bad
 * request) is shown with nothing logged; anything else is logged by code and class only, and routes/+error.svelte
 * shows the text and the request id (kit 3.2.0 types: CaughtError's `kind`).
 */
export const handleError: HandleServerError = (caught) => {
  if (caught.kind === "framework" || caught.kind === "validation")
    return { message: messageOf(caught.error.status === 404 ? "http.not_found" : "http.bad_request") };
  if (caught.kind === "app") return { ...caught.error, message: messageForString(caught.error.message) };
  services().log.logError(caught.error);
  return { message: messageOf("internal.error"), reqId: caught.event.locals.reqId };
};
