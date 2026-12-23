import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { pdq } from "./pdq.ts";
import { runJob } from "./worker.ts";

const distance = (a: string, b: string) => {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let bits = 0;
  for (; x > 0n; x >>= 1n) bits += Number(x & 1n);
  return bits;
};

function pattern(width: number, height: number): Uint8Array {
  const pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      pixels[o] = (x * 7 + y * 3) % 256;
      pixels[o + 1] = (x * y) % 256;
      pixels[o + 2] = ((x ^ y) * 4) % 256;
    }
  }
  return pixels;
}

/** An 800x600 picture of a few soft discs, from raw pixels, so no loader beyond the four the worker opens is needed. */
function photo(seed: number) {
  const width = 800;
  const height = 600;
  const pixels = new Uint8Array(width * height * 3);
  const discs = Array.from({ length: 8 }, (_, i) => ({
    x: (seed * (i + 3) * 37) % width,
    y: (seed * (i + 5) * 53) % height,
    r: 40 + ((seed * (i + 1)) % 120),
    shade: (seed * (i + 7)) % 256,
  }));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = (x + y) % 256;
      for (const disc of discs) if ((x - disc.x) ** 2 + (y - disc.y) ** 2 < disc.r ** 2) value = disc.shade;
      pixels.fill(value, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png();
}

describe("pdq", () => {
  test("matches_the_reference_hasher_bit_for_bit", () => {
    expect(pdq(pattern(97, 61), 97, 61, 3)).toEqual({
      hash: "3ce370c770c7c18e879f878e07871c1e7e3ef01e6076807c06f83cd2e9b0bbe0",
      quality: 100,
    });
  });

  test("a_flat_picture_has_no_quality", () => {
    expect(pdq(new Uint8Array(32 * 32 * 4).fill(200), 32, 32, 4).quality).toBe(0);
  });

  test("a_faint_picture_has_its_hash_and_with_its_contrast_stretched_its_quality", () => {
    const strong = pattern(97, 61);
    const faint = strong.map((value) => 200 + Math.round(value / 32));
    const { hash, quality } = pdq(faint, 97, 61, 3, { stretched: true });
    expect(quality).toBe(100);
    expect(distance(hash, pdq(strong, 97, 61, 3).hash)).toBeLessThanOrEqual(31);
    expect(pdq(faint, 97, 61, 3).quality).toBeLessThan(50);
  });

  test("a_picture_of_one_shade_has_no_quality_however_it_is_stretched", () => {
    const flat = new Uint8Array(32 * 32 * 3).fill(200);
    flat[0] = 201;
    expect(pdq(flat, 32, 32, 3, { stretched: true }).quality).toBe(0);
  });

  test("pixels_short_of_the_picture_are_refused", () => {
    expect(() => pdq(new Uint8Array(10), 4, 4, 3)).toThrow(RangeError);
  });

  test("a_re_encoded_copy_stays_near_and_another_picture_is_far", async () => {
    const original = new Uint8Array(await photo(0x5a17c3).toBuffer());
    const copy = new Uint8Array(await sharp(original).resize(500).jpeg({ quality: 50 }).toBuffer());
    const other = new Uint8Array(await photo(0x1e4b29).toBuffer());
    const job = (bytes: Uint8Array) => runJob({ bytes });
    const [a, b, c] = await Promise.all([job(original), job(copy), job(other)]);
    if (!a.ok || !b.ok || !c.ok) throw new Error("not converted");
    expect(distance(a.pdqs[0]?.hash ?? "", b.pdqs[0]?.hash ?? "")).toBeLessThanOrEqual(31);
    expect(distance(a.pdqs[0]?.hash ?? "", c.pdqs[0]?.hash ?? "")).toBeGreaterThan(31);
  });
});
