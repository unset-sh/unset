import { describe, expect, test } from "bun:test";
import sharp, { type Sharp } from "sharp";
import { convert, MAX_UPLOAD_BYTES } from "./convert.ts";
import { createPlaces } from "./places.ts";
import { createRunJob, createWorker, type Outcome } from "./worker.ts";

const base = () => sharp({ create: { width: 300, height: 200, channels: 3, background: "#3a7" } });
/** A little-endian number of `size` bytes. */
const le = (value: number, size: number) => Array.from({ length: size }, (_, i) => (value >>> (8 * i)) & 0xff);
const chunk = (tag: string, data: readonly number[]) => [
  ...new TextEncoder().encode(tag),
  ...le(data.length, 4),
  ...data,
  ...(data.length % 2 === 1 ? [0] : []),
];

/**
 * Two copies of a still WebP's frame as an animation, built from the container spec
 * (VP8X with the animation flag, ANIM, then one ANMF per frame), since sharp writes no animation from a generated picture.
 */
function animatedWebp(still: Uint8Array, width: number, height: number): Uint8Array {
  const image = [...still.slice(12)]; // The still file's chunks after "RIFF", its size and "WEBP".
  const frame = chunk("ANMF", [
    ...le(0, 3),
    ...le(0, 3),
    ...le(width - 1, 3),
    ...le(height - 1, 3),
    ...le(100, 3),
    0,
    ...image,
  ]);
  const body = [
    ...new TextEncoder().encode("WEBP"),
    ...chunk("VP8X", [0x02, 0, 0, 0, ...le(width - 1, 3), ...le(height - 1, 3)]),
    ...chunk("ANIM", [0, 0, 0, 0, 0, 0]),
    ...frame,
    ...frame,
  ];
  return new Uint8Array([...new TextEncoder().encode("RIFF"), ...le(body.length, 4), ...body]);
}

const bytes = async (image: Sharp) => new Uint8Array(await image.toBuffer());

/** A PNG chunk: its length, type, data and checksum. */
const pngChunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const chunk = Buffer.alloc(body.byteLength + 8);
  chunk.writeUInt32BE(data.byteLength, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(Bun.hash.crc32(body), body.byteLength + 4);
  return chunk;
};

/** A still PNG with an animation control chunk (two frames, forever) after its header, which makes it an APNG. */
async function animatedPng(): Promise<Uint8Array> {
  const still = Buffer.from(await bytes(base().png()));
  const control = pngChunk("acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));
  const afterHeader = 8 + 25;
  return new Uint8Array(Buffer.concat([still.subarray(0, afterHeader), control, still.subarray(afterHeader)]));
}

/** An AVIF with one of its brands rewritten: the file type box keeps its size, so nothing else moves. */
async function avifWithBrand(at: number): Promise<Uint8Array> {
  const file = Buffer.from(await bytes(base().avif()));
  file.write("avis", at, "latin1");
  return new Uint8Array(file);
}

/** An AVIF whose header claims `width` by `height`; a picture refused from its header is never decoded. */
async function avifClaiming(width: number, height: number): Promise<Uint8Array> {
  const file = Buffer.from(await bytes(base().avif()));
  for (let at = file.indexOf("ispe"); at !== -1; at = file.indexOf("ispe", at + 4)) {
    file.writeUInt32BE(width, at + 8);
    file.writeUInt32BE(height, at + 12);
  }
  return new Uint8Array(file);
}

/** A header that claims 30000 by 30000 pixels, past what libvips itself takes under the worker's limit. */
const hugePng = () =>
  new Uint8Array(
    Buffer.concat([
      Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
      pngChunk("IHDR", Buffer.from([0, 0, 0x75, 0x30, 0, 0, 0x75, 0x30, 8, 2, 0, 0, 0])),
      pngChunk("IDAT", Bun.deflateSync(new Uint8Array(1))),
      pngChunk("IEND", new Uint8Array()),
    ]),
  );

describe("convert", () => {
  test("a_jpeg_turned_upright_with_its_metadata_removed", async () => {
    const jpeg = await bytes(
      base()
        .jpeg()
        .withMetadata({ orientation: 6, exif: { IFD0: { Artist: "a person" } } }),
    );
    const result = await convert(jpeg);
    if (!result.ok) throw new Error(result.code);
    expect([result.width, result.height]).toEqual([200, 300]);
    const out = await sharp(result.webp).metadata();
    expect(out.format).toBe("webp");
    expect(out.exif).toBeUndefined();
    expect(out.icc).toBeUndefined();
    expect(out.orientation).toBeUndefined();
  });

  test("png_webp_and_avif_are_read", async () => {
    for (const image of [base().png(), base().webp(), base().avif()]) {
      expect((await convert(await bytes(image))).ok).toBe(true);
    }
  });

  test("a_large_picture_fits_inside_2560_px", async () => {
    const big = sharp({ create: { width: 4000, height: 1000, channels: 3, background: "#123" } }).png();
    const result = await convert(await bytes(big));
    if (!result.ok) throw new Error(result.code);
    expect([result.width, result.height]).toEqual([2560, 640]);
  });

  test("gif_tiff_svg_and_other_bytes_are_unsupported", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    for (const input of [await bytes(base().gif()), await bytes(base().tiff()), svg, new Uint8Array([1, 2, 3])]) {
      expect(await convert(input)).toEqual({ ok: false, code: "unsupported" });
    }
  });

  test("an_animated_webp_is_refused", async () => {
    const frame = await bytes(
      sharp({ create: { width: 4, height: 4, channels: 3, background: "#fff" } }).webp({ lossless: true }),
    );
    expect(await convert(animatedWebp(frame, 4, 4))).toEqual({ ok: false, code: "animated" });
  });

  test("past_the_longest_side_is_too_large", async () => {
    const tall = sharp({ create: { width: 10, height: 12_001, channels: 3, background: "#fff" } }).png();
    expect(await convert(await bytes(tall))).toEqual({ ok: false, code: "too_large" });
  });

  test("a_truncated_jpeg_is_unreadable", async () => {
    const jpeg = await bytes(base().jpeg());
    const cut = jpeg.slice(0, Math.floor(jpeg.byteLength / 2));
    expect(await convert(cut)).toMatchObject({ ok: false });
  });
});

describe("worker", () => {
  const post = (worker: ReturnType<typeof createWorker>, body: Uint8Array) =>
    worker.routes["/convert"].POST(
      new Request("http://worker/convert", {
        method: "POST",
        body,
        headers: { "content-length": String(body.byteLength) },
      }),
    );

  test("a_job_in_its_own_process_answers_the_webp_and_its_size", async () => {
    const response = await post(createWorker(), await bytes(base().png()));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("image-width")).toBe("300");
    expect(response.headers.get("image-height")).toBe("200");
    expect(response.headers.get("picture-pdq")).toMatch(/^[0-9a-f]{64}$/);
    expect(response.headers.get("picture-pdq-quality")).toMatch(/^[0-9]{1,3}$/);
    expect((await sharp(await response.arrayBuffer()).metadata()).format).toBe("webp");
  });

  test("a_refusal_is_a_422_problem_with_its_code", async () => {
    const response = await post(createWorker(), new Uint8Array([1, 2, 3]));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ status: 422, code: "unsupported" });
  });

  test("each_conversion_is_reported_under_the_callers_request_id_or_a_new_one", async () => {
    const reported: { status: number; reqId: string }[] = [];
    const worker = createWorker(
      () => Promise.resolve({ ok: false, code: "failed" }),
      ({ status, reqId }) => reported.push({ status, reqId }),
    );
    const id = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
    const body = new Uint8Array([1]);
    const headers = { "content-length": "1", "x-request-id": id };
    await worker.routes["/convert"].POST(new Request("http://worker/convert", { method: "POST", body, headers }));
    await post(worker, body);
    expect(reported[0]).toEqual({ status: 500, reqId: id });
    expect(reported[1]?.reqId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(reported[1]?.reqId).not.toBe(id);
  });

  test("a_job_that_dies_is_failed", async () => {
    const worker = createWorker(() => Promise.resolve({ ok: false, code: "failed" }));
    expect((await post(worker, new Uint8Array([1]))).status).toBe(500);
  });

  test("a_picture_with_too_many_pixels_is_too_large", async () => {
    for (const input of [hugePng(), await avifClaiming(6000, 5001)]) {
      const response = await post(createWorker(), input);
      expect(await response.json()).toEqual({ status: 422, code: "too_large" });
    }
  });

  test("an_animated_png_and_an_avif_sequence_are_animated", async () => {
    // Offsets 8 and 16 are the major brand and the first compatible one.
    for (const input of [await animatedPng(), await avifWithBrand(8), await avifWithBrand(16)]) {
      const response = await post(createWorker(), input);
      expect(await response.json()).toEqual({ status: 422, code: "animated" });
    }
  });

  test("two_pictures_that_must_each_run_alone_are_both_converted", async () => {
    // Progressive and 56 megapixels: each is heavy enough to take both places.
    const heavy = await bytes(
      sharp({ create: { width: 7500, height: 7500, channels: 3, background: "#357" } }).jpeg({ progressive: true }),
    );
    const worker = createWorker();
    const answers = await Promise.all([post(worker, heavy), post(worker, heavy)]);
    expect(answers.map((response) => response.status)).toEqual([200, 200]);
  }, 30_000);

  test("a_picture_that_cannot_start_in_time_is_answered_busy", async () => {
    const take = createPlaces(2);
    await take(2);
    const response = await post(createWorker(createRunJob({ take, jobMs: 2_000 })), await bytes(base().png()));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 503, code: "busy" });
  });

  test("an_animation_mark_that_is_broken_proves_nothing", async () => {
    const still = Buffer.from(await bytes(base().png()));
    const after = 8 + 25;
    const insert = (chunk: Buffer) =>
      new Uint8Array(Buffer.concat([still.subarray(0, after), chunk, still.subarray(after)]));
    const short = insert(pngChunk("acTL", Buffer.alloc(4)));
    // Claims 8 bytes of data and ends before them.
    const cut = new Uint8Array(insert(pngChunk("acTL", Buffer.alloc(8))).subarray(0, after + 10));
    const overrun = Buffer.from(await avifWithBrand(8));
    overrun.writeUInt32BE(overrun.byteLength + 100, 0);
    for (const input of [short, cut, new Uint8Array(overrun)]) {
      expect(await convert(input)).not.toEqual({ ok: false, code: "animated" });
    }
  });

  test("a_picture_that_cannot_be_encoded_is_answered_not_thrown", async () => {
    const png = await bytes(base().png());
    const operation = ["VipsForeignSaveWebp"];
    sharp.block({ operation });
    try {
      expect(await convert(png)).toEqual({ ok: false, code: "unreadable" });
    } finally {
      sharp.unblock({ operation });
    }
  });

  test("past_two_jobs_at_once_answers_busy", async () => {
    let release = () => {};
    const held = new Promise<Outcome>((resolve) => {
      release = () => resolve({ ok: false, code: "unsupported" });
    });
    const worker = createWorker(() => held);
    const first = post(worker, new Uint8Array([1]));
    const second = post(worker, new Uint8Array([1]));
    expect((await post(worker, new Uint8Array([1]))).status).toBe(503);
    release();
    expect((await first).status).toBe(422);
    expect((await second).status).toBe(422);
  });

  test("an_oversized_or_unsized_body_is_refused_before_it_is_read", async () => {
    const worker = createWorker();
    const big = new Request("http://worker/convert", {
      method: "POST",
      body: new Uint8Array([1]),
      headers: { "content-length": String(MAX_UPLOAD_BYTES + 1) },
    });
    expect((await worker.routes["/convert"].POST(big)).status).toBe(413);
    const none = new Request("http://worker/convert", { method: "POST", headers: { "content-length": "0" } });
    expect((await worker.routes["/convert"].POST(none)).status).toBe(411);
  });
});
