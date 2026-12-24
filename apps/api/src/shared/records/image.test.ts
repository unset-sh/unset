// Library image records and the crop windows a use puts on them, against the generated sh.unset.embed lexicon code.
import { describe, expect, test } from "bun:test";
import { fromJson, sh } from "@unset-sh/lexicons";
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";
import { acceptedCrop, isRecordFile, parseCrop, parseImageRecord } from "./image.ts";

const CID = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const PIXELS = { width: 1920, height: 1080 };

const record = (image: { mimeType: string; size: number }) => ({
  $type: "sh.unset.embed.image",
  image: { $type: "blob", ref: { $link: CID }, ...image },
  aspectRatio: { width: 1920, height: 1080 },
  createdAt: "2026-11-28T12:00:00.000Z",
});

describe("acceptedCrop", () => {
  test("a window that fits and matches its aspect in pixels is the same window", () => {
    // 5625 * 1920 == 10000 * 1080
    const square = { aspect: "1:1", x: 2187, y: 0, width: 5625, height: 10000 } as const;
    expect(acceptedCrop(PIXELS, square)).toBe(square);
    // 9000 * 1920 == 2 * 8000 * 1080
    const wide = { aspect: "2:1", x: 500, y: 1000, width: 9000, height: 8000 } as const;
    expect(acceptedCrop(PIXELS, wide)).toBe(wide);
  });

  test("a window whose proportion is wrong for its aspect is no window", () => {
    expect(acceptedCrop(PIXELS, { aspect: "1:1", x: 0, y: 0, width: 10000, height: 10000 })).toBeUndefined();
    expect(acceptedCrop(PIXELS, { aspect: "1:2", x: 0, y: 0, width: 10000, height: 10000 })).toBeUndefined();
  });

  test("a tall window holds within one pixel per aspect unit of 2 * width * Aw == height * Ah", () => {
    // 2 * 2808 * 1920 == 9984 * 1080
    const tall = { aspect: "1:2", x: 7192, y: 16, width: 2808, height: 9984 } as const;
    expect(acceptedCrop(PIXELS, tall)).toBe(tall);
    // 2812.5 would be exact at full height; 2812 is under a pixel off, 2700 is about 22 px off.
    const near = { aspect: "1:2", x: 0, y: 0, width: 2812, height: 10000 } as const;
    expect(acceptedCrop(PIXELS, near)).toBe(near);
    expect(acceptedCrop(PIXELS, { aspect: "1:2", x: 0, y: 0, width: 2700, height: 10000 })).toBeUndefined();
  });

  test("a window that runs off the image is no window", () => {
    expect(acceptedCrop(PIXELS, { aspect: "1:1", x: 5000, y: 0, width: 5625, height: 10000 })).toBeUndefined();
    expect(
      acceptedCrop({ width: 1000, height: 1000 }, { aspect: "1:1", x: 0, y: 1, width: 10000, height: 10000 }),
    ).toBeUndefined();
  });

  test("the tolerance is compared exactly, past the precision of a float product", () => {
    // A 2:1 window of 10000 by 5000 is |W - H| pixels off; products of 10000 * 2^53 are not exact as floats.
    const wide = { aspect: "2:1", x: 0, y: 0, width: 10000, height: 5000 } as const;
    const W = Number.MAX_SAFE_INTEGER;
    expect(acceptedCrop({ width: W, height: W - 3 }, wide)).toBe(wide);
    expect(acceptedCrop({ width: W, height: W - 4 }, wide)).toBeUndefined();
  });

  test("a pixel size that is not a positive safe integer is no window", () => {
    const full = { aspect: "2:1", x: 0, y: 0, width: 10000, height: 10000 } as const;
    for (const pixels of [
      { width: 0, height: 0 },
      { width: 1920.5, height: 1080 },
      { width: 2 ** 53 * 16, height: 2 ** 53 * 9 },
    ]) {
      expect(acceptedCrop(pixels, full)).toBeUndefined();
    }
  });
});

describe("parseCrop", () => {
  test("keeps only the five crop fields", () => {
    const parsed = parseCrop({
      aspect: "1:1",
      x: 2187,
      y: 0,
      width: 5625,
      height: 10000,
      image: { $type: "blob", ref: { $link: CID }, mimeType: "image/webp", size: 10 },
    });
    expect(parsed).toEqual({ ok: true, crop: { aspect: "1:1", x: 2187, y: 0, width: 5625, height: 10000 } });
    expect(parsed.ok && "image" in parsed.crop).toBe(false);
  });

  test("a fractional coordinate is refused", () => {
    expect(parseCrop({ aspect: "1:1", x: 0, y: 0, width: 0.5, height: 10000 })).toEqual({
      ok: false,
      code: "crop_invalid",
    });
  });

  test("an aspect outside the closed set, an out-of-range value or a non-object is refused", () => {
    for (const raw of [
      { aspect: "4:3", x: 0, y: 0, width: 10000, height: 10000 },
      { aspect: "1:1", x: 10000, y: 0, width: 1, height: 1 },
      { aspect: "1:1", x: 0, y: 0, width: 10001, height: 10000 },
      { aspect: "1:1", x: 0, y: 0, width: 0, height: 10000 },
      { aspect: "1:1", x: 0, y: 0, width: 10000 },
      null,
      "1:1",
    ]) {
      expect(parseCrop(raw)).toEqual({ ok: false, code: "crop_invalid" });
    }
  });
});

describe("parseImageRecord", () => {
  test("a webp blob within the size limit, its pixel size and a datetime", () => {
    const parsed = parseImageRecord(record({ mimeType: "image/webp", size: 820000 }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.record.aspectRatio).toEqual({ width: 1920, height: 1080 });
  });

  test("a blob over 1500000 bytes is refused", () => {
    expect(parseImageRecord(record({ mimeType: "image/webp", size: 1500001 }))).toEqual({
      ok: false,
      code: "record_invalid",
    });
  });

  test("a type other than image/webp is refused", () => {
    expect(parseImageRecord(record({ mimeType: "image/jpeg", size: 820000 }))).toEqual({
      ok: false,
      code: "record_invalid",
    });
  });

  test("a record without its pixel size, with a bad datetime, or that is not an object is refused", () => {
    const { aspectRatio: _aspectRatio, ...noPixels } = record({ mimeType: "image/webp", size: 10 });
    for (const raw of [
      noPixels,
      { ...record({ mimeType: "image/webp", size: 10 }), createdAt: "yesterday" },
      { ...record({ mimeType: "image/webp", size: 10 }), aspectRatio: { width: 0, height: 1080 } },
      null,
      [],
    ]) {
      expect(parseImageRecord(raw)).toEqual({ ok: false, code: "record_invalid" });
    }
  });
});

test("the lexicons take a picture of the largest size unset makes, as a card's and as an avatar, and none larger", () => {
  const sized = (size: number) => {
    const { image, ...rest } = record({ mimeType: "image/webp", size });
    const avatar = sh.unset.actor.profile.$safeParse(fromJson({ $type: "sh.unset.actor.profile", avatar: image }));
    return [parseImageRecord({ image, ...rest }).ok, avatar.success];
  };
  expect(sized(LARGEST_PICTURE_BYTES)).toEqual([true, true]);
  expect(sized(LARGEST_PICTURE_BYTES + 1)).toEqual([false, false]);
});

describe("isRecordFile", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const WEBP = encode("RIFF\x08\x00\x00\x00WEBPVP8 ");
  const PNG = encode("\x89PNG\r\n\x1a\n0000");
  // Raw sha256 CIDs of the two files (@atproto/lex-data 0.1.11 cidForRawBytes).
  const WEBP_CID = "bafkreifektxrk3oi2to6zz5mv4dpwmy5wzgopqzhy7fl4be5kwzf66lq6m";
  const PNG_CID = "bafkreictrqpqhnprxct5qdk7bb7mo5woaqj7o345teguqa7bzusfb5j3ay";
  const named = (cid: string) => {
    const parsed = parseImageRecord({
      $type: "sh.unset.embed.image",
      image: { $type: "blob", ref: { $link: cid }, mimeType: "image/webp", size: 16 },
      aspectRatio: { width: 1, height: 1 },
      createdAt: "2026-12-01T12:00:00.000Z",
    });
    if (!parsed.ok) throw new Error("fixture");
    return parsed.record;
  };

  test("takes_the_webp_file_the_record_names", async () => {
    expect(await isRecordFile(named(WEBP_CID), WEBP)).toBe(true);
  });

  test("refuses_other_bytes_than_the_record_names", async () => {
    expect(await isRecordFile(named(PNG_CID), WEBP)).toBe(false);
  });

  test("refuses_a_file_that_is_not_webp_even_when_the_cid_matches", async () => {
    expect(await isRecordFile(named(PNG_CID), PNG)).toBe(false);
  });

  test("takes_the_largest_picture_and_refuses_one_byte_more_whatever_its_cid", async () => {
    // Their raw sha256 CIDs: WEBP and zeros up to the size.
    const at = "bafkreiaclpwppkg4np6bbue75hglrdtmfravgebfwpdf3d73ttsndyk3ci";
    const over = "bafkreihpkwanxb5jn34ghlp64twbe5vvrmcenk5ntz5tcfphtbefkuluye";
    const sized = (size: number) => {
      const file = new Uint8Array(size);
      file.set(WEBP);
      return file;
    };
    expect(await isRecordFile(named(at), sized(LARGEST_PICTURE_BYTES))).toBe(true);
    expect(await isRecordFile(named(over), sized(LARGEST_PICTURE_BYTES + 1))).toBe(false);
  });
});
