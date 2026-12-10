import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { convert } from "./convert.ts";
import { pdq } from "./pdq.ts";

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

const hex = (value: number) => (value >>> 0).toString(16).padStart(8, "0").slice(-6);
const circle = (seed: number, i: number) =>
  `<circle cx="${(seed * (i + 3) * 37) % 800}" cy="${(seed * (i + 5) * 53) % 600}" r="${40 + ((seed * i) % 90)}" ` +
  `fill="#${hex(Math.imul(seed, i + 1) * 2654435761)}"/>`;
const photo = (seed: number) =>
  sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" ` +
        `fill="#${hex(seed)}"/>${Array.from({ length: 12 }, (_, i) => circle(seed, i)).join("")}</svg>`,
    ),
  ).png();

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

  test("pixels_short_of_the_picture_are_refused", () => {
    expect(() => pdq(new Uint8Array(10), 4, 4, 3)).toThrow(RangeError);
  });

  test("a_re_encoded_copy_stays_near_and_another_picture_is_far", async () => {
    const original = new Uint8Array(await photo(0x5a17c3).toBuffer());
    const copy = new Uint8Array(await sharp(original).resize(500).jpeg({ quality: 50 }).toBuffer());
    const other = new Uint8Array(await photo(0x1e4b29).toBuffer());
    const [a, b, c] = await Promise.all([convert(original), convert(copy), convert(other)]);
    if (!a.ok || !b.ok || !c.ok) throw new Error("not converted");
    expect(distance(a.pdq.hash, b.pdq.hash)).toBeLessThanOrEqual(31);
    expect(distance(a.pdq.hash, c.pdq.hash)).toBeGreaterThan(31);
  });
});
