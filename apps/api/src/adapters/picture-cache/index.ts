// Kept proxy pictures in RustFS (bucket picture-cache, deploy/services/picture-proxy), each under the SHA-256 of its
// source and size, with the proxy's own key, `picture-cache-writer`, whose policy is s3:GetObject and s3:PutObject on
// that bucket and nothing else. Bun's S3Client only signs (presign, Bun 1.4.5 bun-types s3.d.ts); each request goes
// through the egress guard's fetch, held to the store's one origin. A stored file is served only when it is a WebP.
import { S3Client } from "bun";
import type { PictureCache } from "../../domains/picture-proxy/proxy.ts";
import type { Fetch } from "../egress/index.ts";
import type { Secret } from "@unset-sh/server-kit";

export const PICTURE_CACHE_BUCKET = "picture-cache";
/** sh.unset.embed.image's limit, which the worker's output never passes. */
export const MAX_CACHED = 1_500_000;
const PRESIGN_S = 60;
const KEY = /^[0-9a-f]{64}$/;

const isWebp = (bytes: Uint8Array) =>
  bytes.byteLength >= 12 &&
  new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" &&
  new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP";

export function createPictureCache(options: {
  readonly endpoint: string;
  readonly accessKeyId: Secret;
  readonly secretAccessKey: Secret;
  readonly fetch: Fetch;
  readonly onError: (operation: "get" | "put") => void;
}): PictureCache {
  const client = new S3Client({
    endpoint: options.endpoint,
    bucket: PICTURE_CACHE_BUCKET,
    region: "us-east-1",
    accessKeyId: options.accessKeyId.reveal(),
    secretAccessKey: options.secretAccessKey.reveal(),
  });
  return {
    async get(key) {
      if (!KEY.test(key)) return null;
      try {
        const response = await options.fetch(client.presign(key, { method: "GET", expiresIn: PRESIGN_S }));
        if (response.status === 404) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (response.status === 200 && bytes.byteLength <= MAX_CACHED && isWebp(bytes)) return bytes;
      } catch {
        // reported below
      }
      options.onError("get");
      return null;
    },
    async put(key, webp) {
      if (!KEY.test(key) || webp.byteLength > MAX_CACHED) return;
      const url = client.presign(key, { method: "PUT", expiresIn: PRESIGN_S, type: "image/webp" });
      const status = await options
        .fetch(url, { method: "PUT", body: webp, headers: { "content-type": "image/webp" } })
        .then((response) => response.status)
        .catch(() => null);
      if (status !== 200) options.onError("put");
    },
  };
}
