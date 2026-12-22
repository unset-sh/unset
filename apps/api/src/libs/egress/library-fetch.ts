// The fetch shape for libraries that take a custom fetch: @atproto/oauth-client, identity resolvers. Built
// on the guarded request, so policy, pinning, the no-redirect rule and the decompression cap all apply; a plain fetch
// would follow redirects and decompress by itself.
import { atproto, atprotoBlobUpload, LOCAL_PLC_ORIGIN, localPlc, PICTURE_HOP_BYTES, type Policy } from "./policies.ts";
import { type GuardedRequest, type GuardedResponse, type NetGuard, NULL_BODY_STATUSES } from "./request.ts";

export type FetchDefaults = { timeoutMs?: number; maxBytes?: number; accept?: readonly string[] };

/** WHATWG fetch as libraries call it; Bun's `typeof fetch` adds `preconnect`, which no library here needs. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** One Request from fetch's arguments (Bun's typings take a string or URL and a Request in separate overloads). */
const toRequest = (input: string | URL | Request, init?: RequestInit): Request =>
  input instanceof Request ? new Request(input, init) : new Request(String(input), init);

function toResponse({ status, headers: received, body }: GuardedResponse): Response {
  // A 304 has no body here, and its encoding and length describe the file the caller already has.
  if (NULL_BODY_STATUSES.has(status)) return new Response(null, { status, headers: received });
  const headers = new Headers(received);
  // The body is already decoded and measured, so its encoding and length headers no longer describe it.
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(body, { status, headers });
}

async function send(guard: NetGuard, policy: Policy, defaults: FetchDefaults, req: Request): Promise<Response> {
  return toResponse(
    await guard.request(policy, {
      url: req.url,
      method: req.method as NonNullable<GuardedRequest["method"]>, // checked by the guard
      headers: req.headers,
      signal: req.signal,
      body: req.body ?? undefined,
      ...defaults,
    }),
  );
}

/**
 * A WHATWG fetch through `guard`. The caller's `redirect` option is ignored: a redirect is always refused. The method,
 * headers (a `host` header included) and the policy's body cap are checked by the guard, so each refusal is reported.
 */
export function guardedFetch(guard: NetGuard, policy: Policy, defaults: FetchDefaults = {}): Fetch {
  return async (input, init) => send(guard, policy, defaults, toRequest(input, init));
}

/** The one call that sends a member's picture or key copy to their PDS. */
const BLOB_UPLOAD_PATH = "/xrpc/com.atproto.repo.uploadBlob";
/** The one call that reads a file back from a member's space (a private picture, their key copy). */
const SPACE_BLOB_PATH = "/xrpc/com.atproto.space.getBlob";
/** Marks the key copy's read, the one space blob read allowed 5 MiB; stripped here, so it never leaves. */
export const KEY_COPY_READ = "x-unset-key-copy";

/**
 * The one fetch handed to atproto libraries; our own PDS is reached through the guard's internal hosts. A POST
 * to uploadBlob goes under atprotoBlobUpload, whose body may reach 5 MiB, and the key copy's getBlob (KEY_COPY_READ)
 * may answer as much; every other request, a private picture's read included, keeps atproto's 1 MiB. When `plcUrl`
 * (PLC_URL) is the in-stack directory, a GET to that origin goes under localPlc; otherwise atproto refuses it.
 */
export function libraryFetch(guard: NetGuard, plcUrl: URL): Fetch {
  const defaults = { timeoutMs: 10_000, maxBytes: 1024 * 1024 };
  const inStackPlc = plcUrl.origin === LOCAL_PLC_ORIGIN;
  return async (input, init) => {
    const req = toRequest(input, init);
    const { origin, pathname } = new URL(req.url);
    if (req.method === "POST" && pathname === BLOB_UPLOAD_PATH) return send(guard, atprotoBlobUpload, defaults, req);
    const keyCopy = req.headers.has(KEY_COPY_READ) && req.method === "GET" && pathname === SPACE_BLOB_PATH;
    req.headers.delete(KEY_COPY_READ);
    if (inStackPlc && req.method === "GET" && origin === LOCAL_PLC_ORIGIN) return send(guard, localPlc, defaults, req);
    return send(guard, atproto, keyCopy ? { ...defaults, maxBytes: PICTURE_HOP_BYTES } : defaults, req);
  };
}
