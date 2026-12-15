// Separate process: the picture proxy (domains/picture-proxy), run from this image as its own service next to the
// image worker. The edge sends it PICTURE_PROXY_PATH on web's origin; it fetches the source a signed link names,
// has the worker re-encode it, and keeps a kept link's picture in RustFS.
import { bootOrExit } from "@unset-sh/server-kit";
import { createNetGuard, guardedFetch, internalPolicy } from "./adapters/egress/index.ts";
import { createImageConverter } from "./adapters/image-worker/index.ts";
import { createPictureCache, MAX_CACHED } from "./adapters/picture-cache/index.ts";
import { createPictureSource } from "./adapters/picture-source/index.ts";
import { pictureProxyConfig } from "./config.ts";
import { createPictureProxy } from "./domains/picture-proxy/proxy.ts";
import { pictureProxyHandler } from "./server/http/picture-proxy.ts";
import { createLogger } from "./shared/log/index.ts";

const config = bootOrExit(pictureProxyConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const guard = createNetGuard({ internalHosts: [], allowLoopback: false, commit: config.UNSET_COMMIT });
const { PICTURE_CACHE_URL: cacheUrl, PICTURE_CACHE_ACCESS_KEY: accessKeyId, PICTURE_CACHE_SECRET_KEY: secret } = config;
const cache =
  cacheUrl === undefined || accessKeyId === undefined || secret === undefined
    ? undefined
    : createPictureCache({
        endpoint: cacheUrl,
        accessKeyId,
        secretAccessKey: secret,
        fetch: guardedFetch(guard, internalPolicy("picture-cache", [new URL(cacheUrl).origin], 2 * MAX_CACHED), {
          timeoutMs: 5_000,
          maxBytes: 2 * MAX_CACHED,
        }),
        onError: (phase) => log.warn("picture.cache_failed", { phase }),
      });
const { IMAGE_WORKER_CA: ca, INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: key } = config;
const proxy = createPictureProxy({
  key: new Uint8Array(Buffer.from(config.PICTURE_PROXY_KEY.reveal())),
  read: createPictureSource({
    guard,
    timeoutMs: config.PICTURE_SOURCE_TIMEOUT_MS,
    maxBytes: config.PICTURE_SOURCE_MAX_BYTES,
  }),
  convert: createImageConverter({
    origin: config.IMAGE_WORKER_URL,
    timeoutMs: config.IMAGE_WORKER_TIMEOUT_MS,
    ...(ca && cert && key ? { tls: { cert: cert.reveal(), key: key.reveal(), ca: ca.reveal() } } : {}),
  }),
  ...(cache ? { cache } : {}),
  nowS: () => Math.floor(Date.now() / 1000),
  maxInFlight: config.PICTURE_PROXY_MAX_IN_FLIGHT,
});

Bun.serve({ hostname: "0.0.0.0", port: config.LISTEN_PORT, fetch: pictureProxyHandler(proxy, log) });
// GET /health in plain HTTP on loopback, for the image's HEALTHCHECK.
Bun.serve({
  hostname: "127.0.0.1",
  port: config.PROBE_PORT,
  fetch: (request) =>
    new URL(request.url).pathname === "/health" ? new Response("ok") : new Response(null, { status: 404 }),
});
