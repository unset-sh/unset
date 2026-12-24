// The hash child (hash-job.ts) in its own process: it reads only WebP, so a PNG or bytes dressed as WebP get no hash.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import type { Hashed } from "./hash-job.ts";
import { convert } from "./convert.ts";
import { hashWebp, isWebp } from "./hash.ts";
import { pdq } from "./pdq.ts";
import { HASH_MS, JOB_MS, runChild } from "./worker.ts";

const HASH = /^[0-9a-f]{64}$/;
const HASH_JOB = new URL("./hash-job.ts", import.meta.url).pathname;
const picture = () =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 40, b: 90 } } }).composite([
    { input: Buffer.from([0, 0, 0]), raw: { width: 1, height: 1, channels: 3 }, tile: true, blend: "difference" },
  ]);
const hashOf = (webp: Uint8Array) => runChild<Hashed>(HASH_JOB, { webp });

// Hashing leaves only WebP readable in its process, which all test files share: open the other formats again.
const openFormats = async () => void (await convert(new Uint8Array(await picture().png().toBuffer())));
beforeEach(openFormats);
afterAll(openFormats);

test("the hash child is killed at its own deadline, so a short one gives no answer", async () => {
  const webp = new Uint8Array(await picture().webp().toBuffer());
  expect(await runChild<Hashed>(HASH_JOB, { webp }, { timeout: 1 })).toBeUndefined();
  expect(HASH_MS).toBeLessThan(JOB_MS);
});

describe("hashWebp", () => {
  test("hashes_a_webp_and_leaves_jpeg_blocked_until_convert_asks_again", async () => {
    const webp = new Uint8Array(await picture().webp().toBuffer());
    const jpeg = new Uint8Array(await picture().jpeg().toBuffer());
    expect((await hashWebp(webp))?.[0]?.hash).toMatch(HASH);
    expect(
      await sharp(jpeg)
        .metadata()
        .then(
          () => "read",
          () => "blocked",
        ),
    ).toBe("blocked");
    expect((await convert(jpeg)).ok).toBe(true);
  });

  test("refuses_anything_but_a_single_frame_webp", async () => {
    const png = new Uint8Array(await picture().png().toBuffer());
    const frames = [await picture().png().toBuffer(), await picture().negate().png().toBuffer()];
    const pages = new Uint8Array(
      await sharp(frames, { join: { animated: true } })
        .webp()
        .toBuffer(),
    );
    expect(await hashWebp(png)).toBeUndefined();
    expect(await hashWebp(pages)).toBeUndefined();
  });
});

/** A 256 px picture of discs over a slope, each pixel's shade from 0 to 255. */
const shades = Array.from({ length: 256 * 256 }, (_, at) => {
  const [x, y] = [at % 256, Math.trunc(at / 256)];
  const disc = Array.from({ length: 12 }, (_, n) => n).findLast(
    (n) => (x - ((n * 97) % 256)) ** 2 + (y - ((n * 61 + 30) % 256)) ** 2 < (14 + ((n * 7) % 30)) ** 2,
  );
  return disc === undefined ? (x + y) >> 1 : (disc * 83) % 256;
});
/** That picture as RGBA, stored as an upload is. */
async function stored(pixel: (shade: number) => readonly [number, number, number, number]) {
  const png = await sharp(Uint8Array.from(shades.flatMap((shade) => pixel(shade))), {
    raw: { width: 256, height: 256, channels: 4 },
  })
    .png()
    .toBuffer();
  const converted = await convert(new Uint8Array(png));
  if (!converted.ok) throw new Error(converted.code);
  return converted.webp;
}
const apart = (a: string, b: string) => (BigInt(`0x${a}`) ^ BigInt(`0x${b}`)).toString(2).replaceAll("0", "").length;

describe("a picture as people see it", () => {
  const solid = async () => (await hashWebp(await stored((shade) => [shade, shade, shade, 255])))?.[0]?.hash ?? "";
  /** The bits between the opaque picture and the nearest hash good enough to match on. */
  async function nearest(webp: Uint8Array) {
    const listed = await solid();
    const good = ((await hashWebp(webp)) ?? []).filter(({ quality }) => quality >= 50);
    return Math.min(...good.map(({ hash }) => apart(hash, listed)));
  }

  test("one without transparency has the one hash of its stored pixels", async () => {
    const webp = await stored((shade) => [shade, shade, shade, 255]);
    const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
    expect(await hashWebp(webp)).toEqual([pdq(new Uint8Array(data), info.width, info.height, info.channels)]);
  });

  test("one drawn in its transparency matches on light, and on dark", async () => {
    expect(await nearest(await stored((shade) => [0, 0, 0, 255 - shade]))).toBeLessThanOrEqual(31);
    expect(await nearest(await stored((shade) => [255, 255, 255, shade]))).toBeLessThanOrEqual(31);
  });

  test("one that shows on neither light nor dark matches by how it shows between them", async () => {
    const between = (shade: number) =>
      shade >= 128
        ? ([255, 255, 255, (shade - 128) * 2] as const)
        : ([0, 0, 0, Math.min(255, (128 - shade) * 2)] as const);
    expect(await nearest(await stored(between))).toBeLessThanOrEqual(31);
  });

  test("one with other colours under its transparency is still hashed by those", async () => {
    expect(await nearest(await stored((shade) => [shade, shade, shade, 1]))).toBeLessThanOrEqual(31);
  });

  test("a faint one matches, with and without transparency", async () => {
    const faint = (shade: number) => 200 + Math.round(shade / 16);
    expect(await nearest(await stored((shade) => [faint(shade), faint(shade), faint(shade), 255]))).toBeLessThanOrEqual(
      31,
    );
    expect(await nearest(await stored((shade) => [0, 0, 0, Math.round((255 - shade) / 16)]))).toBeLessThanOrEqual(31);
  });

  test("a plain one has nothing to match on", async () => {
    for (const alpha of [255, 128]) {
      const hashes = (await hashWebp(await stored(() => [200, 40, 90, alpha]))) ?? [];
      expect(hashes.length).toBeGreaterThan(0);
      for (const { quality } of hashes) expect(quality).toBeLessThan(50);
    }
  });
});

describe("hash job", () => {
  test("hashes_a_webp", async () => {
    const webp = new Uint8Array(await picture().webp().toBuffer());
    const hashed = await hashOf(webp);
    expect(hashed?.ok && hashed.hashes[0]?.hash).toMatch(HASH);
  });

  test("refuses_a_png", async () => {
    const png = new Uint8Array(await picture().png().toBuffer());
    expect(await hashOf(png)).toEqual({ ok: false });
  });

  test("refuses_a_png_behind_a_riff_webp_header", async () => {
    const png = new Uint8Array(await picture().png().toBuffer());
    const dressed = new Uint8Array([
      ...new TextEncoder().encode("RIFF"),
      0,
      0,
      0,
      0,
      ...new TextEncoder().encode("WEBP"),
      ...png,
    ]);
    expect(isWebp(dressed)).toBe(true);
    expect(await hashOf(dressed)).toEqual({ ok: false });
  });
});
