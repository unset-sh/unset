// Guarded outbound requests. Every caller-influenced HTTP request names a policy, connects only to addresses vetted
// by resolveVetted, follows a redirect only when a GET asks for it (each hop vetted again as a new request), and is
// capped in time, bytes and decompressed bytes. On Bun the connection is fetch to the vetted address itself, with
// the name kept for Host, SNI and the certificate check; an undici Agent with a pinned lookup is not used, since
// Bun's undici shim ignores connect hooks.
import { isIP } from "node:net";
import { pipeline, Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { MIMEType } from "node:util";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";
import { classifyAddress, type Host, isInternalName, parseHost } from "./address-policy.ts";
import { type Policy, requestCap } from "./policies.ts";
import { abortAfter, type NetGuardCode, NetGuardError, type ResolveSeams, resolveVettedWith } from "./resolve.ts";

/** What the composition root passes in (parsed by shared/config netGuardFields, plus wiring). */
export type NetGuardSettings = {
  readonly internalHosts: readonly string[];
  readonly allowLoopback: boolean;
  /** Build commit, sent as `user-agent: unset.sh/<commit>`. */
  readonly commit: string;
  /** Trusted CA certificates (PEM). When set they replace the default trust store; when absent it is used. */
  readonly ca?: string | readonly string[];
  /** Called once per request. It never receives the host, URL or address, so none can reach a log. */
  readonly onRequest?: (event: EgressEvent) => void;
};

/** The one log line per request (SE-7 allowlist: event, dep, status, ms, counts, code). */
export type EgressEvent = {
  readonly event: "egress.request";
  /** The policy's name ("plc", "atproto"): which dependency was called, never which host. */
  readonly dep: string;
  readonly status: number | null;
  readonly ms: number;
  readonly counts: { readonly bytes: number };
  /** Why it failed; `egress.invalid` is a malformed request, thrown as a TypeError or RangeError. */
  readonly code?: NetGuardCode | "egress.invalid";
};

export type GuardedRequest = {
  url: string;
  /** PUT only on an `internal` policy, DELETE only on one that `deletes`; GET and POST on any. */
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /**
   * A `host` header is refused; `user-agent` and `accept-encoding` are always ours. A redirect to another origin gets
   * only `accept` and `accept-language` of these, and is refused when they hold a credential.
   */
  headers?: RequestInit["headers"];
  /** At most the policy's `requestBytes` (1 MiB unless it names more); a stream is read into memory first. */
  body?: Uint8Array | ReadableStream<Uint8Array> | undefined;
  timeoutMs?: number;
  maxBytes?: number;
  accept?: readonly string[];
  /** How many redirects a GET may follow, at most MAX_REDIRECTS; absent or 0 refuses any redirect. */
  redirects?: number;
  signal?: AbortSignal;
};

/** The headers as they were received; the body whole and decoded. */
export type GuardedResponse = { status: number; headers: Headers; body: Uint8Array<ArrayBuffer> };

/** Test seams, not exported from the package: who answers DNS and where sockets land. Vetting still runs. */
export type NetGuardHooks = ResolveSeams & {
  /** Given each vetted address the guard is about to dial, the address to dial instead (a fake server on loopback). */
  dial?: (address: string) => string;
  port?: number;
};

const MAX_TIMEOUT_MS = 30_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DNS_TIMEOUT_MS = 3_000;
const ADDRESS_TIMEOUT_MS = 5_000;
const ACCEPT_ENCODING = "gzip, br, identity";
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Statuses that never carry a body (WHATWG Fetch "null body status"). */
export const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

type Limits = { timeoutMs: number; maxBytes: number; requestBytes: number };
type Seen = { status: number | null; bytes: number };
type Target = { url: URL; host: string; allow: "public" | "private"; loopbackOnly: boolean };

/** Method and limits: a bad value is the caller's programming error, not an egress failure. */
function checkRequest(policy: Policy, req: GuardedRequest): Limits {
  const method: string = req.method ?? "GET";
  const allowed =
    policy.kind === "internal" ? ["GET", "POST", "PUT", ...(policy.deletes ? ["DELETE"] : [])] : ["GET", "POST"];
  if (!allowed.includes(method)) throw new TypeError(`net-guard does not send ${method} on ${policy.kind} policies`);
  const timeoutMs = req.timeoutMs ?? 10_000;
  const maxBytes = req.maxBytes ?? 1024 * 1024;
  if (!(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS)) {
    throw new RangeError("timeoutMs must be an integer in (0, 30000]");
  }
  if (!(Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= MAX_BYTES)) {
    throw new RangeError("maxBytes must be an integer in (0, 64 MiB]");
  }
  const redirects = req.redirects ?? 0;
  if (!(Number.isInteger(redirects) && redirects >= 0 && redirects <= MAX_REDIRECTS)) {
    throw new RangeError("redirects must be an integer in [0, 5]");
  }
  if (redirects > 0 && method !== "GET") throw new TypeError("net-guard follows redirects for GET only");
  return { timeoutMs, maxBytes, requestBytes: requestCap(policy) };
}

/** The caller's headers, then ours, which win. Host is set by the guard itself, to the name it vetted. */
function requestHeaders(given: RequestInit["headers"], commit: string): Headers {
  const headers = new Headers(given);
  if (headers.has("host")) throw new TypeError("net-guard does not take a host header");
  headers.set("accept-encoding", ACCEPT_ENCODING);
  headers.set("user-agent", `unset.sh/${commit}`);
  return headers;
}

const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization", "dpop"];
/** The headers another origin may be given on a redirect; the rest may be a credential, under any name. */
const CROSS_ORIGIN_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "user-agent",
]);

/**
 * Where a redirect leads and what is sent there; that target is then checked as a new request. Refused: an address
 * that is none, a step from https down to http, and another origin for a request that carries a credential.
 */
function nextHop(location: string, from: URL, headers: Headers): { url: URL; headers: Headers } {
  const url = URL.parse(location, from.href);
  if (url === null || (from.protocol === "https:" && url.protocol === "http:")) {
    throw new NetGuardError("egress.redirect");
  }
  if (url.origin === from.origin) return { url, headers };
  if (CREDENTIAL_HEADERS.some((name) => headers.has(name))) throw new NetGuardError("egress.redirect");
  return { url, headers: new Headers([...headers].filter(([name]) => CROSS_ORIGIN_HEADERS.has(name))) };
}

const isLoopbackTarget = (host: Host): boolean => host.name === "localhost" || host.address === "loopback";

/** Step 1: an absolute http(s) URL without credentials. */
function parseTarget(raw: string): URL {
  const url = URL.parse(raw);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) throw new NetGuardError("egress.scheme");
  if (url.username !== "" || url.password !== "") throw new NetGuardError("egress.scheme");
  return url;
}

/**
 * Steps 1 to 3: a well-formed host, then scheme, port and policy, before any DNS. The dev loopback flag never widens a
 * fixed policy.
 */
function checkTarget(policy: Policy, raw: string, settings: NetGuardSettings): Target {
  const url = parseTarget(raw);
  const host = parseHost(url.hostname);
  if (host === null) throw new NetGuardError("egress.host_not_allowed");
  if (policy.kind === "internal") {
    if (!policy.origins.includes(url.origin)) throw new NetGuardError("egress.host_not_allowed");
    return { url, host: host.name, allow: "private", loopbackOnly: false };
  }
  const devLoopback = settings.allowLoopback && isLoopbackTarget(host);
  if (url.protocol !== "https:" && !devLoopback) throw new NetGuardError("egress.scheme");
  if (url.port !== "" && url.port !== "443" && !devLoopback) throw new NetGuardError("egress.port");
  if (policy.kind === "fixed" && !policy.hosts.includes(host.name)) throw new NetGuardError("egress.host_not_allowed");
  if (devLoopback) return { url, host: host.name, allow: "private", loopbackOnly: true };
  if (policy.kind === "fixed") return { url, host: host.name, allow: "public", loopbackOnly: false };
  if (settings.internalHosts.includes(host.name))
    return { url, host: host.name, allow: "private", loopbackOnly: false };
  if (host.address === null && isInternalName(host.name)) throw new NetGuardError("egress.internal_name");
  return { url, host: host.name, allow: "public", loopbackOnly: false };
}

/** The request body in memory, refused past `cap`; a stream is given up once the deadline passes. */
async function bufferBody(body: GuardedRequest["body"], cap: number, signal: AbortSignal) {
  if (body instanceof ReadableStream) return readCapped({ body, headers: new Headers() }, cap, signal);
  if ((body?.length ?? 0) > cap) throw new NetGuardError("egress.too_large");
  return body;
}

/** The media type of a content-type header, lowercase, without parameters; empty when it is missing or malformed. */
export function mediaType(contentType: string | null): string {
  try {
    return new MIMEType(contentType ?? "").essence;
  } catch {
    return "";
  }
}

/** One encoding, or none. Several at once are refused, as is any we do not ask for (`deflate` aside). */
function decoderFor(encoding: string): Transform | null {
  if (encoding === "" || encoding === "identity") return null;
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip();
  if (encoding === "deflate") return createInflate();
  if (encoding === "br") return createBrotliDecompress();
  throw new NetGuardError("egress.encoding");
}

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : "";
};

/** The bytes are not what their encoding says, or end too soon: zlib's codes, and Brotli's for a format error. */
const isDecodeError = (error: unknown): boolean =>
  /^(Z_DATA_ERROR|Z_BUF_ERROR|Z_NEED_DICT|ERR__ERROR_FORMAT_\w+)$/.test(codeOf(error));

/** A redirect the request asked to follow: where it points, before that target is vetted. */
class Redirected extends Error {
  readonly location: string;
  constructor(location: string) {
    super("redirected");
    this.location = location;
  }
}

/** Passes bytes through, failing with `egress.too_large` once more than `maxBytes` raw (encoded) bytes arrive. */
function rawCap(maxBytes: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      done(total > maxBytes ? new NetGuardError("egress.too_large") : null, chunk);
    },
  });
}

/**
 * Steps 9 and 10: the body under the cap, counted both as it arrives and as it decodes, so neither a bomb nor an
 * endless run of empty compressed members gets past it. A corrupt encoding is `egress.encoding`.
 */
async function decodedBody(response: Response, maxBytes: number, signal: AbortSignal) {
  const { body, headers } = response;
  const decoder = decoderFor((headers.get("content-encoding") ?? "").trim().toLowerCase());
  if (body === null || decoder === null) return readCapped(response, maxBytes, signal);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- apps/chat's check reads this file with the DOM ReadableStream, which needs it
  const encoded = Readable.fromWeb(body as unknown as NodeReadableStream<Uint8Array>);
  const decoded = pipeline(encoded, rawCap(maxBytes), decoder, () => undefined); // errors reach the reader
  try {
    const web = Readable.toWeb(decoded) as unknown as ReadableStream<Uint8Array>;
    return await readCapped({ body: web, headers }, maxBytes, signal);
  } catch (error) {
    throw isDecodeError(error) ? new NetGuardError("egress.encoding") : error;
  }
}

/** The response checks, in order, then the body. A status outside 200 to 599 is not a final HTTP response. */
async function readBody(
  response: Response,
  follow: boolean,
  req: GuardedRequest,
  maxBytes: number,
  signal: AbortSignal,
) {
  const { status, headers, body } = response;
  try {
    if (status < 200 || status > 599) throw new NetGuardError("egress.connect");
    if (REDIRECTS.has(status)) {
      const location = headers.get("location");
      if (!follow || location === null) throw new NetGuardError("egress.redirect");
      throw new Redirected(location);
    }
    // Nothing to type-check or decode: the headers may describe a body that was not sent.
    if (NULL_BODY_STATUSES.has(status)) return { status, headers, body: new Uint8Array(0) };
    if (req.accept && !req.accept.includes(mediaType(headers.get("content-type")))) {
      throw new NetGuardError("egress.content_type");
    }
    return { status, headers, body: await decodedBody(response, maxBytes, signal) };
  } finally {
    // A body nobody has taken is told to stop, without waiting for it. A reader cleans up its own.
    // ast-grep-ignore: no-silent-catch
    if (body?.locked === false) body.cancel().catch(() => undefined);
  }
}

/**
 * The codes Bun 1.5.0's `fetch` gives a connection that was not made or was lost, measured on macOS and Linux. Only
 * these let another address be tried. EADDRNOTAVAIL is an IPv6 address on a machine without IPv6.
 */
const CONNECTION_LOST: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
]);
/** And those it gives a failed handshake (EPROTO) or a certificate it does not accept. */
const TLS_FAILED: ReadonlySet<string> = new Set([
  "EPROTO",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/**
 * Every failure on the way out as a NetGuardError; an abort (deadline or caller) is `egress.timeout`, during DNS too.
 * None may leave as the TypeError `fetch` throws: the atproto OAuth library reads a TypeError as a broken token set and
 * deletes it, which signs the member out. That is also why the body is read whole before the answer is handed over. A
 * failure we do not know counts as a failed connection.
 */
function egressError(error: unknown, signal: AbortSignal): NetGuardError {
  if (error instanceof BodyTooLargeError) return new NetGuardError("egress.too_large");
  const known = error instanceof NetGuardError;
  if (signal.aborted && (!known || error.code === "egress.dns_timeout")) return new NetGuardError("egress.timeout");
  if (known) return error;
  return new NetGuardError(TLS_FAILED.has(codeOf(error)) ? "egress.tls" : "egress.connect");
}

/** An address in a URL's host: IPv6 in brackets. */
const urlHost = (address: string): string => (isIP(address) === 6 ? `[${address}]` : address);

/**
 * One request to one vetted address: the URL names the address, so Bun resolves nothing, while `Host` and
 * `tls.serverName` carry the name for SNI and the certificate check (an IP literal gets no server name, so its
 * certificate must name the address). `proxy: false` keeps the environment's proxy out of it, `decompress: false`
 * lets decodedBody count and decode the bytes itself, and `keepalive: false` ends the connection with the request.
 */
function dialOnce(
  address: string,
  { url, host }: Target,
  prepared: Prepared,
  signal: AbortSignal,
  settings: NetGuardSettings,
  hooks: NetGuardHooks,
): Promise<Response> {
  const target = new URL(url);
  target.hostname = urlHost(hooks.dial ? hooks.dial(address) : address);
  if (hooks.port !== undefined) target.port = String(hooks.port);
  const headers = new Headers(prepared.headers);
  headers.set("host", url.port === "" ? urlHost(host) : `${urlHost(host)}:${url.port}`);
  const ca = settings.ca === undefined ? {} : { ca: settings.ca as string | string[] };
  const tls =
    url.protocol === "https:"
      ? { tls: { rejectUnauthorized: true, ...(isIP(host) === 0 ? { serverName: host } : {}), ...ca } }
      : {};
  return fetch(target, {
    method: prepared.method,
    headers,
    ...(prepared.body ? { body: prepared.body } : {}),
    signal,
    redirect: "manual",
    proxy: false,
    decompress: false,
    keepalive: false,
    ...tls,
  } as BunFetchRequestInit);
}

type Prepared = { method: string; headers: Headers; body: Uint8Array | undefined };
/** Whether the call may still go to a second address: once in all, whichever hop needs it. */
type Fallback = { left: boolean };

/**
 * One answer from the vetted addresses. A timeout or a lost connection does not prove that a request was never applied,
 * so a POST is sent once, to one address, with the whole deadline. A method that may be repeated has ADDRESS_TIMEOUT_MS
 * to get headers from the first address, and is then sent once more, to the second, if the connection was the problem.
 * That is once for the whole call: a redirect brings no new try.
 */
async function dialVetted(
  [first, second]: readonly string[],
  fallback: Fallback,
  signal: AbortSignal,
  dial: (address: string, signal: AbortSignal) => Promise<Response>,
): Promise<Response> {
  if (first === undefined) throw new NetGuardError("egress.dns_failed");
  if (second === undefined || !fallback.left) return dial(first, signal);
  const slow = abortAfter(ADDRESS_TIMEOUT_MS);
  try {
    return await dial(first, AbortSignal.any([signal, slow.signal]));
  } catch (error) {
    if (signal.aborted || !(slow.signal.aborted || CONNECTION_LOST.has(codeOf(error)))) throw error;
  } finally {
    slow.clear();
  }
  fallback.left = false;
  return dial(second, signal);
}

/** Steps 4 to 8 for one vetted target: its addresses, then its answer, unread. */
async function exchange(
  target: Target,
  prepared: Prepared,
  fallback: Fallback,
  timeoutMs: number,
  signal: AbortSignal,
  settings: NetGuardSettings,
  hooks: NetGuardHooks,
): Promise<Response> {
  const addresses = await resolveVettedWith(
    target.host,
    { allow: target.allow },
    {
      timeoutMs: Math.min(DNS_TIMEOUT_MS, timeoutMs),
      signal,
      ...(hooks.lookup ? { lookup: hooks.lookup } : {}),
      ...(hooks.createResolver ? { createResolver: hooks.createResolver } : {}),
    },
  );
  if (target.loopbackOnly && !addresses.every((a) => classifyAddress(a) === "loopback")) {
    throw new NetGuardError("egress.private_address");
  }
  return dialVetted(addresses, fallback, signal, (address, until) =>
    dialOnce(address, target, prepared, until, settings, hooks),
  );
}

/** Every step in order: the request's own checks, then target, body and exchange under one deadline. */
async function guarded(
  policy: Policy,
  req: GuardedRequest,
  settings: NetGuardSettings,
  hooks: NetGuardHooks,
  seen: Seen,
): Promise<GuardedResponse> {
  const limits = checkRequest(policy, req);
  let headers = requestHeaders(req.headers, settings.commit);
  const deadline = abortAfter(limits.timeoutMs);
  const signal = req.signal ? AbortSignal.any([deadline.signal, req.signal]) : deadline.signal;
  try {
    if (signal.aborted) throw new NetGuardError("egress.timeout"); // before any DNS lookup
    const body = await bufferBody(req.body, limits.requestBytes, signal);
    const method = req.method ?? "GET";
    const fallback = { left: method !== "POST" };
    let url = req.url;
    for (let left = req.redirects ?? 0; ; left -= 1) {
      const target = checkTarget(policy, url, settings);
      const prepared = { method, headers, body };
      const response = await exchange(target, prepared, fallback, limits.timeoutMs, signal, settings, hooks);
      seen.status = response.status;
      try {
        const read = await readBody(response, left > 0, req, limits.maxBytes, signal);
        seen.bytes = read.body.length;
        return read;
      } catch (error) {
        if (!(error instanceof Redirected)) throw error;
        const next = nextHop(error.location, target.url, headers);
        url = next.url.href;
        headers = next.headers;
      }
    }
  } catch (error) {
    const failure = egressError(error, signal);
    // Whether the answer was a failure tells what being too large means for what was asked.
    throw failure.code === "egress.too_large" && seen.status !== null
      ? new NetGuardError(failure.code, seen.status)
      : failure;
  } finally {
    deadline.clear();
  }
}

function report(settings: NetGuardSettings, event: EgressEvent): void {
  try {
    settings.onRequest?.(event);
  } catch {
    // A failing log callback must not change the egress outcome, and reporting it from here could let the target reach a log.
  }
}

/** The guard with test seams; production code uses `createNetGuard`. */
export function createNetGuardWith(settings: NetGuardSettings, hooks: NetGuardHooks) {
  const request = async (policy: Policy, req: GuardedRequest): Promise<GuardedResponse> => {
    const started = performance.now();
    const seen: Seen = { status: null, bytes: 0 };
    let code: EgressEvent["code"];
    try {
      return await guarded(policy, req, settings, hooks, seen);
    } catch (error) {
      code = error instanceof NetGuardError ? error.code : "egress.invalid";
      throw error;
    } finally {
      const ms = Math.round(performance.now() - started);
      const event = {
        event: "egress.request",
        dep: policy.name,
        status: seen.status,
        ms,
        counts: { bytes: seen.bytes },
      } as const;
      report(settings, code === undefined ? event : { ...event, code });
    }
  };
  return { request };
}

export type NetGuard = ReturnType<typeof createNetGuardWith>;

export const createNetGuard = (settings: NetGuardSettings): NetGuard => createNetGuardWith(settings, {});
