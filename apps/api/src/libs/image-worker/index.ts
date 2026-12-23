// The image worker's client (apps/image-worker, `POST /convert`): the picture's bytes go out, the WebP comes back with
// its pixel size in the `image-width` and `image-height` headers and its PDQ hashes in `picture-pdq` and
// `picture-pdq-quality`, in the same order, and a refusal is a problem document with the
// worker's code. Over mutual TLS outside dev and test, as every service hop is: the API shows its internal
// certificate and trusts only the CA that signed the worker's (Bun's `fetch` `tls` option, as web's mutualTlsFetch).
// The worker is one fixed, configured origin on a private network, so the public egress guard (libs/egress) does
// not apply.
import { readCapped, requestIdHeaders } from "@unset-sh/server-kit";
import type { ImageConverter, PictureCode } from "../../modules/image/upload.ts";
import { MAX_WEBP_BYTES } from "../../modules/image/upload.ts";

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

type Hashes = Extract<Awaited<ReturnType<ImageConverter>>, { ok: true }>["pdqs"];

/** The hashes the worker answered, or undefined for anything but one to three hashes with a quality each. */
function hashesOf(headers: Headers): Hashes | undefined {
  const hashes = headers.get("picture-pdq")?.split(" ") ?? [];
  const qualities = headers.get("picture-pdq-quality")?.split(" ") ?? [];
  const whole =
    hashes.length > 0 &&
    hashes.length <= 3 &&
    hashes.length === qualities.length &&
    hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash)) &&
    qualities.every((quality) => /^(100|[1-9]?[0-9])$/.test(quality));
  return whole ? hashes.map((hash, at) => ({ hash, quality: Number(qualities[at]) })) : undefined;
}

export function createImageConverter(options: {
  readonly origin: string;
  readonly tls?: WorkerTls;
  readonly timeoutMs: number;
  /** For pictures somebody reads, not uploads: the worker gives them no place an upload could need (its `READING`). */
  readonly reading?: boolean;
  readonly fetcher?: typeof fetch;
}): ImageConverter {
  const base = options.fetcher ?? fetch;
  const url = new URL("/convert", options.origin).href;
  return async (bytes) => {
    let response: Response;
    let body: Uint8Array;
    const deadline = AbortSignal.timeout(options.timeoutMs);
    try {
      response = await base(url, {
        method: "POST",
        body: bytes,
        headers: {
          "content-type": "application/octet-stream",
          ...(options.reading === true ? { "picture-reading": "1" } : {}),
          ...requestIdHeaders(),
        },
        redirect: "error",
        signal: deadline,
        ...(options.tls === undefined ? {} : { tls: { ...options.tls } }),
      });
      body = await readCapped(response, MAX_WEBP_BYTES, deadline);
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
    const pdqs = hashesOf(response.headers);
    // The worker is trusted to convert, not to be right: an answer that is not a WebP within the lexicon's limit, with
    // its size, is no answer.
    const isWebp =
      body.byteLength >= 12 &&
      new TextDecoder().decode(body.subarray(0, 4)) === "RIFF" &&
      new TextDecoder().decode(body.subarray(8, 12)) === "WEBP";
    if (response.status !== 200 || width === undefined || height === undefined || !isWebp || pdqs === undefined) {
      return { ok: false, code: "unavailable" };
    }
    return { ok: true, image: { webp: body, width, height }, pdqs };
  };
}
