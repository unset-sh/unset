import { describe, expect, test } from "bun:test";
import { MAX_WEBP_BYTES } from "../../domains/image/upload.ts";
import { createImageConverter } from "./index.ts";

const webp = new Uint8Array([...new TextEncoder().encode("RIFF"), 4, 0, 0, 0, ...new TextEncoder().encode("WEBP")]);
const HASH = "ab".repeat(32);
const hashed = { "picture-pdq": HASH, "picture-pdq-quality": "87" };
const answering = (response: Response, seen?: (init: RequestInit) => void): typeof fetch =>
  ((_url: string, init: RequestInit) => {
    seen?.(init);
    return Promise.resolve(response);
  }) as unknown as typeof fetch;
const convert = (response: Response, seen?: (init: RequestInit) => void) =>
  createImageConverter({
    origin: "https://image-worker:8090",
    timeoutMs: 1_000,
    tls: { cert: "C", key: "K", ca: "A" },
    fetcher: answering(response, seen),
  })(new Uint8Array([1, 2]));

describe("image worker client", () => {
  test("a_webp_with_its_size_is_the_image_and_the_call_shows_the_client_certificate", async () => {
    let init: RequestInit | undefined;
    const result = await convert(
      new Response(webp, { headers: { "image-width": "640", "image-height": "480", ...hashed } }),
      (given) => (init = given),
    );
    expect(result).toEqual({ ok: true, image: { webp, width: 640, height: 480 }, pdq: { hash: HASH, quality: 87 } });
    expect((init as RequestInit & { tls?: unknown }).tls).toEqual({ cert: "C", key: "K", ca: "A" });
    expect(new Headers(init?.headers).has("longest-side")).toBe(false);
  });

  test("a_longest_side_is_asked_for_in_its_header", async () => {
    let init: RequestInit | undefined;
    await createImageConverter({
      origin: "https://image-worker:8090",
      timeoutMs: 1_000,
      fetcher: answering(new Response(webp), (given) => (init = given)),
    })(new Uint8Array([1]), 512);
    expect(new Headers(init?.headers).get("longest-side")).toBe("512");
  });

  test("the_worker_refusals_map_to_codes", async () => {
    const problem = (status: number, code: string) => Response.json({ status, code }, { status });
    expect(await convert(problem(422, "animated"))).toEqual({ ok: false, code: "animated" });
    expect(await convert(problem(422, "something_else"))).toEqual({ ok: false, code: "unavailable" });
    expect(await convert(problem(503, "busy"))).toEqual({ ok: false, code: "busy" });
    expect(await convert(problem(413, "too_large"))).toEqual({ ok: false, code: "too_large" });
    expect(await convert(problem(500, "failed"))).toEqual({ ok: false, code: "unavailable" });
  });

  test("an_answer_that_is_not_a_sized_hashed_webp_is_no_answer", async () => {
    expect(await convert(new Response(webp))).toEqual({ ok: false, code: "unavailable" });
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const sized = { "image-width": "1", "image-height": "1" };
    expect(await convert(new Response(png, { headers: { ...sized, ...hashed } }))).toEqual({
      ok: false,
      code: "unavailable",
    });
    for (const pdq of [
      {},
      { "picture-pdq": HASH },
      { ...hashed, "picture-pdq": "AB".repeat(32) },
      { ...hashed, "picture-pdq-quality": "101" },
    ]) {
      expect(await convert(new Response(webp, { headers: { ...sized, ...pdq } }))).toEqual({
        ok: false,
        code: "unavailable",
      });
    }
  });

  test("an_answer_over_the_webp_cap_is_unavailable_and_never_read_whole", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    const sized = { "image-width": "1", "image-height": "1", ...hashed };
    expect(await convert(new Response(endless, { headers: sized }))).toEqual({ ok: false, code: "unavailable" });
    expect(pulled * 64 * 1024).toBeLessThan(MAX_WEBP_BYTES + 2 * 64 * 1024);
  });

  test("a_worker_that_cannot_be_reached_is_unavailable", async () => {
    const failing = (() => Promise.reject(new Error("refused"))) as unknown as typeof fetch;
    const result = await createImageConverter({ origin: "https://w", timeoutMs: 10, fetcher: failing })(
      new Uint8Array([1]),
    );
    expect(result).toEqual({ ok: false, code: "unavailable" });
  });
});
