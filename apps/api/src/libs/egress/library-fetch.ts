// The fetch shape for libraries that take a custom fetch, such as @atproto/oauth-client. Built
// on the guarded request, so policy, pinning, the no-redirect rule and the decompression cap all apply; a plain fetch
// would follow redirects and decompress by itself.
import { atproto, atprotoBlobUpload, PICTURE_HOP_BYTES, PICTURE_READ_BYTES, type Policy } from "./policies.ts";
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

/** Whether the call reads a picture from a member's space: any file there but the key copy (KEY_COPY_READ). */
export function readsPicture(input: string | URL | Request, init?: RequestInit): boolean {
  const request = input instanceof Request ? input : undefined;
  const headers = new Headers(init?.headers ?? request?.headers);
  return (
    (init?.method ?? request?.method ?? "GET") === "GET" &&
    new URL(request?.url ?? String(input)).pathname === SPACE_BLOB_PATH &&
    !headers.has(KEY_COPY_READ)
  );
}

/**
 * The one fetch handed to atproto libraries; our own PDS is reached through the guard's internal hosts. A POST
 * to uploadBlob goes under atprotoBlobUpload, whose body may reach 5 MiB, and the key copy's getBlob (KEY_COPY_READ)
 * may answer as much; any other getBlob from a space is a picture's and may answer PICTURE_READ_BYTES. Every other
 * request keeps atproto's 1 MiB. DID documents are not asked for here (../atproto/identity-network.ts).
 */
export function libraryFetch(guard: NetGuard): Fetch {
  const defaults = { timeoutMs: 10_000, maxBytes: 1024 * 1024 };
  return async (input, init) => {
    const req = toRequest(input, init);
    const { pathname } = new URL(req.url);
    if (req.method === "POST" && pathname === BLOB_UPLOAD_PATH) return send(guard, atprotoBlobUpload, defaults, req);
    const picture = readsPicture(req);
    const keyCopy = req.headers.has(KEY_COPY_READ) && req.method === "GET" && pathname === SPACE_BLOB_PATH;
    req.headers.delete(KEY_COPY_READ);
    const maxBytes = keyCopy ? PICTURE_HOP_BYTES : picture ? PICTURE_READ_BYTES : defaults.maxBytes;
    return send(guard, atproto, { ...defaults, maxBytes }, req);
  };
}
