// The image worker's client (apps/image-worker, `POST /convert`): the picture's bytes go out, the WebP and its pixel
// size come back in the `image-width` and `image-height` headers, and a refusal is a problem document with the
// worker's code. Over mutual TLS outside dev and test, as every service hop is: the API shows its internal
// certificate and trusts only the CA that signed the worker's (Bun 1.4.5 `fetch` option `tls`, as web's
// mutualTlsFetch in apps/web/src/lib/server/backend/accounts.ts). The worker is one fixed, configured origin on a
// private network, so the public egress guard (adapters/egress) does not apply.
import { requestIdHeaders } from "@unset-sh/server-kit";
import type { ImageConverter, PictureCode } from "../../domains/image/upload.ts";
import { MAX_WEBP_BYTES } from "../../domains/image/upload.ts";

export type WorkerTls = { readonly cert: string; readonly key: string; readonly ca: string };

const PICTURE_CODES: ReadonlySet<string> = new Set<PictureCode>([
  "unsupported",
  "animated",
  "too_large",
  "unreadable",
  "too_detailed",
]);

const size = (header: string | null) => {
  const value = Number(header);
  return header !== null && /^[1-9][0-9]{0,4}$/.test(header) ? value : undefined;
};

export function createImageConverter(options: {
  readonly origin: string;
  readonly tls?: WorkerTls;
  readonly timeoutMs: number;
  readonly fetcher?: typeof fetch;
}): ImageConverter {
  const base = options.fetcher ?? fetch;
  const url = new URL("/convert", options.origin).href;
  return async (bytes, longestSide) => {
    let response: Response;
    let body: Uint8Array;
    try {
      response = await base(url, {
        method: "POST",
        body: bytes,
        headers: {
          "content-type": "application/octet-stream",
          ...requestIdHeaders(),
          ...(longestSide === undefined ? {} : { "longest-side": String(longestSide) }),
        },
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs),
        ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
      });
      body = new Uint8Array(await response.arrayBuffer());
    } catch {
      return { ok: false, code: "unavailable" };
    }
    if (response.status === 503) return { ok: false, code: "busy" };
    if (response.status === 413) return { ok: false, code: "too_large" };
    if (response.status === 422) {
      let code: unknown;
      try {
        code = (JSON.parse(new TextDecoder().decode(body)) as { code?: unknown }).code;
      } catch {
        code = undefined;
      }
      return typeof code === "string" && PICTURE_CODES.has(code)
        ? { ok: false, code: code as PictureCode }
        : { ok: false, code: "unavailable" };
    }
    const width = size(response.headers.get("image-width"));
    const height = size(response.headers.get("image-height"));
    // The worker is trusted to convert, not to be right: an answer that is not a WebP within the lexicon's limit, with
    // its size, is no answer.
    const isWebp =
      body.byteLength >= 12 &&
      new TextDecoder().decode(body.subarray(0, 4)) === "RIFF" &&
      new TextDecoder().decode(body.subarray(8, 12)) === "WEBP";
    if (response.status !== 200 || width === undefined || height === undefined || !isWebp) {
      return { ok: false, code: "unavailable" };
    }
    if (body.byteLength > MAX_WEBP_BYTES) return { ok: false, code: "unavailable" };
    return { ok: true, image: { webp: body, width, height } };
  };
}
