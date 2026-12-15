// The hash child (hash-job.ts) in its own process: it reads only WebP, so a PNG or bytes dressed as WebP get no hash.
import { afterAll, describe, expect, test } from "bun:test";
import sharp from "sharp";
import type { Hashed } from "./hash-job.ts";
import { convert } from "./convert.ts";
import { hashWebp, isWebp } from "./hash.ts";
import { HASH_MS, JOB_MS, runChild } from "./worker.ts";

const HASH = /^[0-9a-f]{64}$/;
const HASH_JOB = new URL("./hash-job.ts", import.meta.url).pathname;
const picture = () =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 40, b: 90 } } }).composite([
    { input: Buffer.from([0, 0, 0]), raw: { width: 1, height: 1, channels: 3 }, tile: true, blend: "difference" },
  ]);
const hashOf = (webp: Uint8Array) => runChild<Hashed>(HASH_JOB, { webp });

test("the hash child is killed at its own deadline, so a short one gives no answer", async () => {
  const webp = new Uint8Array(await picture().webp().toBuffer());
  expect(await runChild<Hashed>(HASH_JOB, { webp }, { timeout: 1 })).toBeUndefined();
  expect(HASH_MS).toBeLessThan(JOB_MS);
});

describe("hashWebp", () => {
  afterAll(async () => {
    await convert(new Uint8Array(await picture().png().toBuffer()));
  });

  test("hashes_a_webp_and_leaves_jpeg_blocked_until_convert_asks_again", async () => {
    const webp = new Uint8Array(await picture().webp().toBuffer());
    const jpeg = new Uint8Array(await picture().jpeg().toBuffer());
    expect((await hashWebp(webp))?.hash).toMatch(HASH);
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

describe("hash job", () => {
  test("hashes_a_webp", async () => {
    const webp = new Uint8Array(await picture().webp().toBuffer());
    const hashed = await hashOf(webp);
    expect(hashed?.ok && hashed.hash).toMatch(HASH);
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
