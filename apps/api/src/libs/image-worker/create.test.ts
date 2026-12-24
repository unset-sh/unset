// The configured converter against a local HTTP server that answers as the image worker does (`POST /convert`,
// apps/image-worker). index.test.ts holds the client's rules for odd answers.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createImageWorker } from "./create.ts";

/** The smallest PNG: one transparent pixel. */
const PNG = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
);
const WEBP = new Uint8Array([...new TextEncoder().encode("RIFF"), 4, 0, 0, 0, ...new TextEncoder().encode("WEBP")]);
const HASH = "ab".repeat(32);

let answering: "converts" | "refuses" | "hangs" = "converts";
let received: { method: string; path: string; bytes: Uint8Array } | undefined;
let release = () => {};
let worker: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  worker = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      received = { method: request.method, path: new URL(request.url).pathname, bytes: await request.bytes() };
      if (answering === "hangs") await new Promise<void>((done) => (release = done));
      if (answering === "refuses") return Response.json({ status: 422, code: "animated" }, { status: 422 });
      return new Response(WEBP, {
        headers: { "image-width": "1", "image-height": "1", "picture-pdq": HASH, "picture-pdq-quality": "87" },
      });
    },
  });
});
afterAll(() => worker.stop(true));

/** The converter as the API builds it from its configuration. */
function converter(url: string, timeoutMs = 5_000) {
  const convert = createImageWorker({
    IMAGE_WORKER_URL: url,
    IMAGE_WORKER_TIMEOUT_MS: timeoutMs,
    IMAGE_WORKER_CA: undefined,
    INTERNAL_TLS_CERT: undefined,
    INTERNAL_TLS_KEY: undefined,
  });
  if (convert === undefined) throw new Error("no converter");
  return convert;
}
const url = () => worker.url.href;

test("without a worker URL there is no converter", () => {
  expect(
    createImageWorker({
      IMAGE_WORKER_URL: undefined,
      IMAGE_WORKER_TIMEOUT_MS: 1_000,
      IMAGE_WORKER_CA: undefined,
      INTERNAL_TLS_CERT: undefined,
      INTERNAL_TLS_KEY: undefined,
    }),
  ).toBeUndefined();
});

test("a picture goes to the worker and its WebP comes back with size and hash", async () => {
  answering = "converts";
  expect(await converter(url())(PNG)).toEqual({
    ok: true,
    image: { webp: WEBP, width: 1, height: 1 },
    pdqs: [{ hash: HASH, quality: 87 }],
  });
  expect(received).toEqual({ method: "POST", path: "/convert", bytes: PNG });
});

test("the worker's refusal is the caller's", async () => {
  answering = "refuses";
  expect(await converter(url())(PNG)).toEqual({ ok: false, code: "animated" });
});

test("a worker that does not answer within the configured time is unavailable", async () => {
  answering = "hangs";
  try {
    expect(await converter(url(), 100)(PNG)).toEqual({ ok: false, code: "unavailable" });
  } finally {
    release();
  }
}, 2_000);

test("a worker that is down is unavailable", async () => {
  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const address = gone.url.href;
  await gone.stop(true);
  expect(await converter(address)(PNG)).toEqual({ ok: false, code: "unavailable" });
});
