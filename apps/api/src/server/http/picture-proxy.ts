// The picture proxy's HTTP face: GET on a signed link path, a WebP or a bare status back. The edge routes
// PICTURE_PROXY_PATH on web's origin here and strips cookies and credentials first, so this process never sees a
// session. Every answer is inert: a fixed picture type, nosniff and a sandboxed policy with nothing allowed, so even a
// file opened on its own can run nothing.
import type { ProxyAnswer } from "../../domains/picture-proxy/proxy.ts";
import { PICTURE_PROXY_PATH } from "../../domains/picture-proxy/link.ts";
import type { Logger } from "../../shared/log/index.ts";

/** A kept picture's link never changes what it names; an expiring link's picture is the viewer's alone. */
const KEPT_CACHE = "public, max-age=604800, immutable";
const ONCE_CACHE = "private, max-age=3600";
const INERT = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
} as const;
const STATUS: Record<Exclude<ProxyAnswer, { ok: true }>["code"], number> = {
  not_found: 404,
  refused: 422,
  busy: 503,
  unavailable: 502,
};

export function pictureProxyHandler(proxy: (path: string) => Promise<ProxyAnswer>, log: Logger) {
  return async (request: Request): Promise<Response> => {
    const started = performance.now();
    const url = new URL(request.url);
    let response: Response;
    if (request.method !== "GET" && request.method !== "HEAD") {
      response = new Response(null, { status: 405, headers: { allow: "GET, HEAD", ...INERT } });
    } else if (!url.pathname.startsWith(PICTURE_PROXY_PATH) || url.search !== "") {
      response = new Response(null, { status: 404, headers: { "cache-control": "no-store", ...INERT } });
    } else {
      const answer = await proxy(url.pathname).catch((): ProxyAnswer => ({ ok: false, code: "unavailable" }));
      response = answer.ok
        ? new Response(request.method === "HEAD" ? null : answer.webp, {
            headers: {
              "content-type": "image/webp",
              "content-length": String(answer.webp.byteLength),
              "cache-control": answer.kept ? KEPT_CACHE : ONCE_CACHE,
              ...INERT,
            },
          })
        : new Response(null, {
            status: STATUS[answer.code],
            headers: {
              "cache-control": "no-store",
              ...(answer.code === "busy" ? { "retry-after": "5" } : {}),
              ...INERT,
            },
          });
    }
    log.info("picture.request", {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      status: response.status,
      ms: Math.round(performance.now() - started),
    });
    return response;
  };
}
