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

function toResponse(result: GuardedResponse): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(result.headers)) {
    // The body is already decoded and measured, so its encoding and length headers no longer describe it.
    if (name === "content-encoding" || name === "content-length") continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  const body = NULL_BODY_STATUSES.has(result.status) ? null : result.body;
  return new Response(body as ConstructorParameters<typeof Response>[0], { status: result.status, headers });
}

/**
 * A WHATWG fetch through `guard`. The caller's `redirect` option is ignored: a redirect is always refused. The method,
 * headers (a `host` header included) and the policy's body cap are checked by the guard, so each refusal is reported.
 */
export function guardedFetch(guard: NetGuard, policy: Policy, defaults: FetchDefaults = {}): Fetch {
  return async (input, init) => {
    const req = toRequest(input, init);
    const headers: Record<string, string> = Object.fromEntries(req.headers);
    const options: GuardedRequest = {
      url: req.url,
      method: req.method as "GET" | "POST" | "PUT" | "DELETE", // checked by the guard
      headers,
      signal: req.signal,
      ...(req.body ? { body: req.body } : {}),
      ...(defaults.timeoutMs ? { timeoutMs: defaults.timeoutMs } : {}),
      ...(defaults.maxBytes ? { maxBytes: defaults.maxBytes } : {}),
      ...(defaults.accept ? { accept: defaults.accept } : {}),
    };
    return toResponse(await guard.request(policy, options));
  };
}

/** The one call that sends a member's picture or key copy to their PDS (https://atproto.com/specs/xrpc). */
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
  const plain = guardedFetch(guard, atproto, defaults);
  const upload = guardedFetch(guard, atprotoBlobUpload, defaults);
  const keyCopy = guardedFetch(guard, atproto, { ...defaults, maxBytes: PICTURE_HOP_BYTES });
  const inStackPlc = plcUrl.origin === LOCAL_PLC_ORIGIN ? guardedFetch(guard, localPlc, defaults) : undefined;
  return (input, init) => {
    const req = toRequest(input, init);
    const url = URL.canParse(req.url) ? new URL(req.url) : undefined;
    const path = url?.pathname ?? "";
    if (req.method === "POST" && path === BLOB_UPLOAD_PATH) return upload(req);
    const marked = req.headers.has(KEY_COPY_READ);
    req.headers.delete(KEY_COPY_READ);
    if (inStackPlc && req.method === "GET" && url?.origin === LOCAL_PLC_ORIGIN) return inStackPlc(req);
    return marked && req.method === "GET" && path === SPACE_BLOB_PATH ? keyCopy(req) : plain(req);
  };
}
