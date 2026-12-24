// The request gate of the web process: route policy, body limits, rate limits, session, deadline and CSP.
// The order and the reasons are in docs/site/running.md.
import { randomUUID } from "node:crypto";
import { untilAbort } from "@unset-sh/server-kit";
import { isRedirect, type RequestEvent, redirect } from "@sveltejs/kit";
import type { Handle, HandleServerError, ServerInit } from "@sveltejs/kit/hooks";
import { building, dev } from "$app/env";
import {
  AppError,
  ERROR_CODES,
  type ErrorCode,
  isUnanswered,
  messageForString,
  messageOf,
  withErrorParam,
} from "#lib/errors/index.ts";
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
import { type ClientIp, createEdgeRequestId } from "#lib/server/http/index.ts";
import { type PolicyName, refusalOf } from "#lib/server/http/limits/policies.ts";
import { limitFor, needsItsMember, openedForOf, type RoutePolicy } from "#lib/server/http/policy.ts";
import { OPENED_FOR_HEADER } from "#lib/shell/opened-for.ts";
import { refusalAction, refusalPage, wantsPage } from "#lib/server/http/refusal-page.ts";
import { policyOf } from "#lib/server/http/routes.ts";
import { config, markLogged, stylesheet } from "#lib/server/runtime.ts";
import { cookieValue, dropCookie, putCookie, SITE_PATH } from "#lib/server/sign-in/cookies.ts";
import { loginAttemptSigningKey, mintLoginAttempt, verifiedLoginAttempt } from "#lib/server/sign-in/login-attempt.ts";
import { themeOr } from "#lib/theme.ts";
import { accessOf, accessWords } from "#lib/accessibility.ts";
import { forgetSession, memberOf, UNFINISHED } from "#lib/server/sign-in/session.ts";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { emailGate, TERMS_PATH, termsGate, VERIFY_EMAIL_PATH } from "#lib/server/sign-in/email-gate.ts";
import { FRAME_SOURCES } from "#lib/embeds/providers.ts";
import { serverTiming, stepsField, timed } from "#lib/server/timing.ts";
import { CALLER_GONE, methodField } from "#lib/server/log/index.ts";

/** SvelteKit's Origin check covers exactly these types, so refusing other POST bodies keeps every POST under it. */
const FORM_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data"]);

const ZERO_SCRIPT = zeroScriptCsp(config.ORIGIN);
const edgeRequestId = createEdgeRequestId(config);

/** What the gate answers instead of the route; `finished` turns it into the page, the action's answer or plain text. */
type Refusal = Readonly<{ status: number; code: string; headers?: Readonly<Record<string, string>> }>;

const refuse = (status: number, code: string, headers: Readonly<Record<string, string>> = {}): Refusal => ({
  status,
  code,
  headers,
});

/** Checks on the request itself, before anyone is identified: method, body type and declared size. */
function requestProblem(request: Request, policy: RoutePolicy): Refusal | undefined {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  if (request.method !== "POST") return refuse(405, "http.method_not_allowed", { allow: "GET, HEAD, POST" });
  if (policy.maxBody === undefined) return refuse(405, "http.method_not_allowed", { allow: "GET, HEAD" });
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!FORM_TYPES.has(type)) return refuse(415, "http.unsupported_media_type");
  // A body with no declared length (chunked) is refused; BODY_SIZE_LIMIT still counts what is read.
  const length = Number(request.headers.get("content-length") ?? "NaN");
  if (!Number.isFinite(length) || length > policy.maxBody)
    return refuse(413, "http.payload_too_large", { connection: "close" });
  return undefined;
}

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
): Promise<Refusal | undefined> {
  const verdict = await services().limiter.consume(name, subject);
  return verdict.ok ? undefined : refuse(429, refusalOf(name), { "retry-after": String(verdict.retryAfterS) });
}

/** The gate, in order; a Refusal means the request stops there. */
async function gate(
  { event, resolve }: Parameters<Handle>[0],
  policy: RoutePolicy | undefined,
): Promise<Response | Refusal> {
  if (policy === undefined) {
    services().log.error("error", { code: "internal.error", route: "/unlisted" }); // a route with no policy: refuse, never guess
    return refuse(500, "internal.error");
  }
  const problem = requestProblem(event.request, policy);
  if (problem) return problem;
  const limit = limitFor(event.request.method, event.url, policy);
  return underDeadline(event, policy, async (deadline) => {
    const stopped =
      (await addressProblem(event, policy, limit)) ?? (await sessionProblem(event, policy, limit, deadline));
    if (stopped) return stopped;
    deadline.throwIfAborted();
    return timed("resolve", () => resolve(event, { transformPageChunk: themed(policy, event) })).finally(() =>
      forgetSession(event.request),
    );
  });
}

/** The limits before anyone is identified: this address's own, and in socket mode this browser's sign-in key. */
async function addressProblem(
  event: RequestEvent,
  policy: RoutePolicy,
  limit: PolicyName,
): Promise<Refusal | undefined> {
  // Socket mode has no per-address key (the peer is the proxy), so sign-in is counted by a cookie web mints; a
  // sign-in step without a valid one is refused before the limiter. Header mode keys by address.
  const signInClient = config.TRUSTED_PROXY_MODE === "socket" && (limit === "login" || policy.writeLimit === "login");
  const client = signInClient ? loginClientFrom(event.request.headers.get("cookie")) : undefined;
  if (signInClient && limit === "login" && client === null) return refuse(403, "login.attempt_missing");
  const ip = policy.probe ? null : services().clientIp(event.request.headers, event.getClientAddress());
  event.locals.clientIp = config.TRUSTED_PROXY_MODE === "header" ? ip : null;
  if (policy.probe) return undefined;
  const byIp = await timed("limit-route", () =>
    limited(limit, { ip, ...(client !== undefined && limit === "login" ? { client } : {}) }),
  );
  if (byIp) return byIp;
  if (client === null && event.request.method === "GET" && policy.writeLimit === "login") {
    // Each key is a fresh sign-in bucket, so handing them out has a limit of its own.
    const minting = await limited("loginKey", { ip });
    if (minting) return minting;
    putCookie(event.cookies, "attempt", mintLoginAttempt(attemptKey()));
  }
  return undefined;
}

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
  limit: PolicyName,
  deadline: AbortSignal,
): Promise<Refusal | undefined> {
  if (policy.session === undefined) return undefined;
  deadline.throwIfAborted();
  const asking = await timed("session", () => memberOf(event, deadline, policy.sessionCheck));
  // Said on any page, also one a visitor may read: whoever opens it believes they have just signed in.
  if (asking === UNFINISHED && event.request.method === "GET" && wantsPage(event.request, event.isDataRequest))
    redirect(303, withErrorParam("/login", "login.unfinished"));
  const member = asking === UNFINISHED ? undefined : asking;
  const membersOwn = needsItsMember(event.request.method, event.url, policy);
  if (member === undefined) {
    // A member's window, posted once they signed out, is not a visitor's: they sign in again first.
    const membersWindow = membersOwn && openedForOf(event.url) !== null;
    // SvelteKit's redirect keeps cookie changes and answers client-side navigation in the form its client expects.
    if (policy.session !== "optional" || membersWindow) {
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
  if (membersOwn && openedForOf(event.url) !== member.did) return refuse(409, "account.changed");
  // A script's read for a window another member, or a visitor, opened: nothing of this member's is shown there.
  const readFor = event.request.headers.get(OPENED_FOR_HEADER);
  if (readFor !== null && readFor !== member.did) return refuse(409, "account.changed");
  if (termsGate(policy, member.legal, AGREED_VERSIONS) === "terms") redirect(303, TERMS_PATH);
  if (emailGate(policy.session, member.email) === "verify") redirect(303, VERIFY_EMAIL_PATH);
  event.locals.member = member;
  return timed("limit-member", () => limited(limit, { did: member.did }));
}

/**
 * Runs the gate and the route until the route's deadline, or until the caller hangs up. Loads and actions pass
 * `locals.deadline` to every call they make, so both stop those too. Past the deadline the visitor gets 503; work that
 * ends later is logged and never sent.
 */
async function underDeadline(
  event: RequestEvent,
  policy: RoutePolicy,
  run: (deadline: AbortSignal) => Promise<Response | Refusal>,
): Promise<Response | Refusal> {
  const { signal: hungUp } = event.request;
  const deadline = AbortSignal.any([hungUp, AbortSignal.timeout(policy.deadlineMs ?? config.REQUEST_DEADLINE_MS)]);
  event.locals.deadline = deadline;
  const work = run(deadline);
  try {
    return await untilAbort(work, deadline);
  } catch (error) {
    if (!deadline.aborted) throw error;
  }
  if (hungUp.aborted) return refuse(CALLER_GONE, "http.caller_gone");
  const { log } = services();
  const fields = { route: event.route.id ?? "/unmatched", reqId: event.locals.reqId };
  log.warn("http.deadline", fields);
  const late = () => log.warn("http.late_result", fields);
  void work.then(late, late);
  // The API may still carry out a change it was asked for, so that one is not called failed.
  const reads = event.request.method === "GET" || event.request.method === "HEAD";
  return refuse(503, reads ? "http.deadline" : "http.outcome_unknown");
}

/** Builds every service before the first request, so a failure stops the process before server.ts listens. */
export const init: ServerInit = async () => {
  if (!building) await startServices();
};

/** What a caught error is answered with: a public catalog failure keeps its status and code, else 500. Only the code is sent. */
function failureOf(error: unknown): { readonly status: number; readonly code: ErrorCode } {
  services().log.logError(error);
  if (error instanceof AppError && ERROR_CODES[error.code].public) return { status: error.status, code: error.code };
  return { status: 500, code: "internal.error" };
}

/**
 * The gate's outcome, an unexpected error as a code, and the route's headers, then the request's log line. server.ts
 * sets the headers every response carries.
 */
export const handle: Handle = async (input) => {
  const { event } = input;
  const started = performance.now();
  const given = event.request.headers.get("x-request-id") ?? undefined;
  event.locals.reqId = edgeRequestId(given, event.getClientAddress()) ?? randomUUID();
  event.locals.steps = [];
  const policy = policyOf(event.route.id);
  let status = 500;
  try {
    const answer = await gate(input, policy).catch((error: unknown) => {
      if (isRedirect(error)) throw error; // SvelteKit builds it; server.ts still gives it the headers
      return failureOf(error);
    });
    const response = await notModified(event.request, finished(event, policy, answer));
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

/** A refusal as its caller reads it: a page for a browser's document request, an action's failure, else its code as text. */
function refusalResponse(
  { request, isDataRequest, locals }: RequestEvent,
  refusal: Refusal,
  styled: boolean,
): Response {
  const { status, code } = refusal;
  const headers = new Headers({ "content-type": "text/plain; charset=utf-8", ...refusal.headers });
  if (wantsPage(request, isDataRequest))
    return refusalPage(code, status, headers, locals.reqId, styled ? stylesheet() : undefined);
  if (request.headers.has("x-sveltekit-action")) return refusalAction(code, status, headers);
  return new Response(`${code}\n`, { status, headers });
}

/**
 * The answer with its route's headers. An `app` page keeps SvelteKit's CSP, narrowed; every other response gets its
 * group's fixed one. App pages, pages that read the session and any response that sets a cookie are private, never
 * stored and vary on Cookie.
 */
function finished(event: RequestEvent, policy: RoutePolicy | undefined, answer: Response | Refusal): Response {
  const group = policy?.group ?? "static";
  const refusal = answer instanceof Response ? undefined : answer;
  const page = refusal !== undefined && group !== "static" && wantsPage(event.request, event.isDataRequest);
  // A copy, since SvelteKit's own responses may have immutable headers.
  const response =
    answer instanceof Response ? new Response(answer.body, answer) : refusalResponse(event, answer, group !== "static");
  const { headers } = response;
  headers.delete("x-sveltekit-page"); // SvelteKit's own mark, which tells a visitor nothing they need
  const html = headers.get("content-type")?.startsWith("text/html") === true;
  // Both route and loaded content opt in. A failure, data request or unlisted route always stays out of search.
  const searchable =
    config.SEARCH_LISTING === "on" &&
    policy?.search === true &&
    event.locals.searchVisible === true &&
    !event.isDataRequest &&
    response.status === 200 &&
    html;
  headers.set("x-robots-tag", searchable ? "index, follow, max-image-preview:large" : "noindex");
  // A plugin page named by its hash is kept by the member's browser, unless this response also sets a cookie.
  const kept = policy?.pluginFrame === "page" && headers.get("cache-control") === PLUGIN_FRAME_CACHE;
  // A 303 is not cacheable without explicit freshness (RFC 9110 §15.4.4); this keeps it so behind any cache.
  if (response.status >= 300 && response.status < 400 && !headers.has("cache-control")) {
    headers.set("cache-control", "no-store");
  }
  // A page that reads the session may differ per browser even in the public group, so it is cached like an app page.
  const personal = group === "app" || policy?.session !== undefined;
  if ((personal && (html || event.isDataRequest)) || headers.has("set-cookie")) {
    if (!kept || headers.has("set-cookie")) headers.set("cache-control", "private, no-store");
    headers.append("vary", "Cookie");
  }
  const kit = headers.get("content-security-policy");
  // The app group's fallback CSP (default-src 'none') would block a refusal page's stylesheet, so it uses the public one.
  const csp = kit !== null && group === "app" ? kitPolicy(kit) : ZERO_SCRIPT[page ? "public" : group];
  headers.set("content-security-policy", csp);
  if (page) return response;
  if (event.locals.steps.length > 0) headers.set("server-timing", serverTiming(event.locals.steps));
  if (policy?.framable === true) {
    headers.set("content-security-policy", framedBySelf(csp));
    headers.set("x-frame-options", "SAMEORIGIN");
  }
  if (policy?.pluginFrame === "page") {
    headers.set("content-security-policy", PLUGIN_FRAME_CSP);
    headers.set("x-frame-options", "SAMEORIGIN");
  }
  // A refusal names no policy, so it keeps the one of its group.
  if (policy?.pluginFrame === "wrapper" && response.status === 200 && kit !== null) {
    headers.set("content-security-policy", kit);
    headers.set("x-frame-options", "SAMEORIGIN");
  }
  return response;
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
 * message as given). A public failure of ours keeps its status and words, as in the gate. SvelteKit's own
 * errors are not logged; anything else is logged by code and class only.
 */
export const handleError: HandleServerError = (caught) => {
  const reqId = caught.event.locals.reqId;
  if (caught.kind === "framework" || caught.kind === "validation")
    return { message: messageOf(caught.error.status === 404 ? "http.not_found" : "http.bad_request"), reqId };
  if (caught.kind === "app") return { ...caught.error, message: messageForString(caught.error.message), reqId };
  // A page left before it was ready stops what it asks, also marking what it lists as seen. Its log line says 499.
  const { method, signal } = caught.event.request;
  if (method === "GET" && signal.aborted && isUnanswered(caught.error))
    return { status: caught.error.status, message: messageOf(caught.error.code), reqId };
  const { status, code } = failureOf(caught.error);
  return { status, message: messageOf(code), reqId };
};
