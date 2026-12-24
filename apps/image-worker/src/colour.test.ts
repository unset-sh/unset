// Upright pictures and true colours through `POST /convert`, compared as decoded pixels: WebP is lossy, so within a
// tolerance.
import { describe, expect, test } from "bun:test";
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";
import sharp, { type Sharp } from "sharp";
import { createWorker } from "./worker.ts";

const [WIDTH, HEIGHT] = [96, 64];
type Pixel = readonly number[];

/** Four flat quarters, so that a turned or mirrored picture shows. */
const QUARTERS: readonly Pixel[] = [
  [200, 40, 40],
  [40, 160, 60],
  [40, 60, 190],
  [200, 180, 40],
];
const quarterOf = (x: number, y: number) => (y < HEIGHT / 2 ? 0 : 2) + (x < WIDTH / 2 ? 0 : 1);
const picture = (colours: readonly Pixel[]) => {
  const channels = (colours[0]?.length ?? 3) as 3 | 4;
  const data = Buffer.from(
    Array.from({ length: WIDTH * HEIGHT }, (_, i) => colours[quarterOf(i % WIDTH, Math.floor(i / WIDTH))] ?? []).flat(),
  );
  return sharp(data, { raw: { width: WIDTH, height: HEIGHT, channels } });
};

async function converted(image: Sharp | Uint8Array) {
  const body = new Uint8Array(image instanceof Uint8Array ? image : await image.toBuffer());
  const headers = { "content-length": String(body.byteLength) };
  const request = new Request("http://worker/convert", { method: "POST", body, headers });
  const response = await createWorker().routes["/convert"].POST(request);
  expect(response.status).toBe(200);
  const webp = new Uint8Array(await response.arrayBuffer());
  const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
  /** The pixel in the middle of a quarter. */
  const middle = (quarter: number) => {
    const x = (quarter % 2 === 0 ? 1 : 3) * (info.width / 4);
    const y = (quarter < 2 ? 1 : 3) * (info.height / 4);
    const at = (y * info.width + x) * info.channels;
    return [...data.subarray(at, at + info.channels)];
  };
  return { webp, data, info, middle };
}

function expectNear(actual: Pixel, wanted: Pixel, tolerance = 8) {
  expect(actual).toHaveLength(wanted.length);
  const off = actual.map((value, i) => Math.abs(value - (wanted[i] ?? 0)));
  expect({ actual, wanted, far: Math.max(...off) > tolerance }).toEqual({ actual, wanted, far: false });
}

const expectQuarters = (out: Awaited<ReturnType<typeof converted>>, wanted: readonly Pixel[], tolerance?: number) => {
  for (const [quarter, colour] of wanted.entries()) expectNear(out.middle(quarter), colour, tolerance);
};

describe("colours and orientation", () => {
  test("a_mirrored_orientation_tag_is_applied", async () => {
    // Orientation 2 is mirrored left to right.
    const out = await converted(picture(QUARTERS).withMetadata({ orientation: 2 }).png());
    const [a, b, c, d] = QUARTERS as [Pixel, Pixel, Pixel, Pixel];
    expectQuarters(out, [b, a, d, c]);
  });

  test("half_transparent_pixels_keep_their_colour_and_opacity", async () => {
    const colours = QUARTERS.map((colour, i) => [...colour, i === 0 ? 255 : 128]);
    expectQuarters(await converted(picture(colours).png()), colours);
  });

  test("grey_with_alpha_becomes_grey_with_that_alpha", async () => {
    const colours = [30, 90, 160, 220].map((grey) => [grey, grey, grey, 128]);
    const source = await picture(colours).toColourspace("b-w").png().toBuffer();
    expect((await sharp(source).metadata()).channels).toBe(2);
    expectQuarters(await converted(source), colours);
  });

  test("a_cmyk_picture_is_converted_through_its_profile", async () => {
    const source = await picture(QUARTERS).withIccProfile("cmyk").jpeg({ quality: 95 }).toBuffer();
    expect((await sharp(source).metadata()).space).toBe("cmyk");
    // What libvips' own profile conversion of the source gives, without our resize and encoding.
    const reference = await sharp(source).toColourspace("srgb").raw().toBuffer();
    const at = (quarter: number) => {
      const i = ((quarter < 2 ? 16 : 48) * WIDTH + (quarter % 2 === 0 ? 24 : 72)) * 3;
      return [...reference.subarray(i, i + 3)];
    };
    expectQuarters(await converted(source), [0, 1, 2, 3].map(at));
  });

  test("sixteen_bit_colour_is_scaled_to_eight", async () => {
    const source = await picture(QUARTERS).toColourspace("rgb16").png().toBuffer();
    expect((await sharp(source).metadata()).depth).toBe("ushort");
    expectQuarters(await converted(source), QUARTERS);
  });

  test("a_picture_too_large_at_the_first_quality_is_encoded_lower", async () => {
    const side = 2048;
    // Grain over a gradient, from a fixed generator.
    let seed = 1;
    const data = Buffer.alloc(side * side * 3);
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      data[i] = 64 + ((i / 3) % side) / 16 + ((seed >>> 16) % 56);
    }
    const raw = { width: side, height: side, channels: 3 } as const;
    const first = await sharp(data, { raw }).webp({ quality: 85 }).toBuffer();
    expect(first.byteLength).toBeGreaterThan(LARGEST_PICTURE_BYTES);
    const out = await converted(sharp(data, { raw }).png({ compressionLevel: 1 }));
    expect(out.webp.byteLength).toBeLessThanOrEqual(LARGEST_PICTURE_BYTES);
    let off = 0;
    for (let i = 0; i < data.length; i++) off += Math.abs((out.data[i] ?? 0) - (data[i] ?? 0));
    expect(off / data.length).toBeLessThan(20);
  }, 30_000);
});
