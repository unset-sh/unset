// The walkers on hand-built files, byte by byte: what each format keeps and drops, orientation, and refusals. That
// real files still decode to the same pixels is proved against the image worker's decoder in
// apps/image-worker/src/stripped.test.ts.
import { describe, expect, test } from "bun:test";
import { orientationOf, orientationTiff } from "./exif.ts";
import { stripFoundWebp, stripMetadata } from "./index.ts";

const text = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0));
const join = (...parts: (Uint8Array | readonly number[])[]) => {
  const all = parts.flatMap((part) => [...part]);
  return Uint8Array.from(all);
};
const has = (bytes: Uint8Array, value: string) => Buffer.from(bytes).includes(Buffer.from(text(value)));
const be16 = (value: number) => [value >>> 8, value & 0xff];
const be32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const le32 = (value: number) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, value >>> 24];

/** Little-endian Exif with a camera name, a GPS IFD pointer and `orientation`, as phones write it. */
function cameraExif(orientation: number): Uint8Array {
  const entries = [
    [0x10f, 2, 4, ...text("Cam\0")], // Make, inline.
    [0x112, 3, 1, orientation, 0, 0, 0], // Orientation.
    [0x8825, 4, 1, 0x40, 0, 0, 0], // GPS IFD pointer.
  ];
  const ifd = entries.flatMap(([tag = 0, type = 0, count = 0, ...value]) => [
    tag & 0xff,
    tag >>> 8,
    type,
    0,
    count,
    0,
    0,
    0,
    ...value,
  ]);
  return join(text("II*\0"), [8, 0, 0, 0], [entries.length, 0], ifd, [0, 0, 0, 0], text("GPS 51.5N 0.1W"));
}

const segment = (marker: number, payload: Uint8Array) => join([0xff, marker], be16(payload.byteLength + 2), payload);

function jpeg(orientation: number): Uint8Array {
  return join(
    [0xff, 0xd8],
    segment(0xe0, text("JFIF\0thumbnail")),
    segment(0xe1, join(text("Exif\0\0"), cameraExif(orientation))),
    segment(0xe1, text("http://ns.adobe.com/xap/1.0/\0<creator>Jane</creator>")),
    segment(0xe2, text("ICC_PROFILE\0\x01\x01profile")),
    segment(0xee, text("Adobe\0\x64")),
    segment(0xfe, text("a comment")),
    segment(0xdb, text("quant tables")),
    segment(0xc0, text("frame")),
    segment(0xda, text("scan 1")),
    // Entropy-coded data with a stuffed byte, a restart marker and fill bytes before the next marker.
    [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff],
    segment(0xeb, text("JUMBF provenance")),
    segment(0xda, text("scan 2")),
    [0x78],
    [0xff, 0xd9],
    text("trailer with a second picture"),
  );
}

function pngChunk(type: string, data: Uint8Array) {
  // The CRC is not checked by the walker, which copies kept chunks whole.
  return join(be32(data.byteLength), text(type), data, [0, 0, 0, 0]);
}

function png(orientation: number): Uint8Array {
  return join(
    text("\x89PNG\r\n\x1a\n"),
    pngChunk("IHDR", text("header-13-byt")),
    pngChunk("iCCP", text("profile")),
    pngChunk("tEXt", text("Author\0Jane")),
    pngChunk("eXIf", cameraExif(orientation)),
    pngChunk("IDAT", text("pixels")),
    pngChunk("tIME", text("1234567")),
    pngChunk("IEND", new Uint8Array()),
    text("trailer"),
  );
}

function webpChunk(type: string, data: Uint8Array) {
  return join(text(type), le32(data.byteLength), data, data.byteLength % 2 === 1 ? [0] : []);
}

function webp(orientation: number): Uint8Array {
  const body = join(
    text("WEBP"),
    webpChunk("VP8X", Uint8Array.of(0x2c, 0, 0, 0, 1, 0, 0, 1, 0, 0)),
    webpChunk("ICCP", text("profile")),
    webpChunk("VP8L", text("pixels")),
    webpChunk("EXIF", join(text("Exif\0\0"), cameraExif(orientation))),
    webpChunk("XMP ", text("<creator>Jane</creator>")),
    webpChunk("ZZZZ", text("private")),
  );
  return join(text("RIFF"), le32(body.byteLength), body, text("trailer"));
}

function stripped(bytes: Uint8Array) {
  const result = stripMetadata(bytes);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe("JPEG", () => {
  test("keeps the tables, frame, scans, colour profile and Adobe segment, and drops the rest", () => {
    const input = jpeg(1);
    const before = input.slice();
    const { bytes, type } = stripped(input);
    expect(type).toBe("image/jpeg");
    expect(input).toEqual(before);
    for (const gone of ["JFIF", "Cam", "GPS", "Jane", "a comment", "JUMBF", "trailer", "Exif"]) {
      expect(has(bytes, gone)).toBe(false);
    }
    for (const kept of ["ICC_PROFILE", "Adobe", "quant tables", "frame", "scan 1", "scan 2"]) {
      expect(has(bytes, kept)).toBe(true);
    }
    // The entropy-coded data is copied byte for byte, stuffing, restart marker and fill included.
    expect(Buffer.from(bytes).includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff]))).toBe(true);
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...bytes.subarray(-2)]).toEqual([0xff, 0xd9]);
  });

  test("keeps a turned picture's orientation in an Exif block of its own", () => {
    const { bytes } = stripped(jpeg(6));
    expect([...bytes.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe1]);
    // SOI, the APP1 marker and length, then "Exif\0\0": the TIFF block starts at byte 12.
    const tiff = bytes.subarray(12, 12 + orientationTiff(6).byteLength);
    expect(orientationOf(tiff)).toBe(6);
    expect(has(bytes, "Cam")).toBe(false);
    expect(has(bytes, "GPS")).toBe(false);
  });

  test("refuses a file cut off inside a scan or before any", () => {
    const whole = jpeg(1);
    expect(stripMetadata(whole.subarray(0, whole.indexOf(0x56) + 1))).toEqual({ ok: false, reason: "unreadable" });
    expect(stripMetadata(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))).toEqual({ ok: false, reason: "unreadable" });
    expect(stripMetadata(join([0xff, 0xd8], [0xff, 0xdb, 0x00, 0x40, 1, 2]))).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });
});

describe("PNG", () => {
  test("keeps the picture's chunks and drops text, Exif, time and the trailer", () => {
    const { bytes, type } = stripped(png(1));
    expect(type).toBe("image/png");
    for (const gone of ["tEXt", "Jane", "eXIf", "Cam", "GPS", "tIME", "trailer"]) expect(has(bytes, gone)).toBe(false);
    for (const kept of ["IHDR", "iCCP", "IDAT", "IEND"]) expect(has(bytes, kept)).toBe(true);
  });

  test("keeps a turned picture's orientation in an eXIf chunk before the image data", () => {
    const { bytes } = stripped(png(8));
    const at = Buffer.from(bytes).indexOf("eXIf");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(Buffer.from(bytes).indexOf("IDAT"));
    expect(orientationOf(bytes.subarray(at + 4))).toBe(8);
    expect(has(bytes, "GPS")).toBe(false);
  });

  test("refuses a file without IHDR first, without image data, or cut off", () => {
    const sig = text("\x89PNG\r\n\x1a\n");
    expect(stripMetadata(join(sig, pngChunk("tEXt", text("x"))))).toEqual({ ok: false, reason: "unreadable" });
    const noData = join(sig, pngChunk("IHDR", text("h")), pngChunk("IEND", new Uint8Array()));
    expect(stripMetadata(noData)).toEqual({ ok: false, reason: "unreadable" });
    const whole = png(1);
    expect(stripMetadata(whole.subarray(0, 60))).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("WebP", () => {
  test("keeps VP8X, the colour profile and image data, and clears the metadata flags", () => {
    const { bytes, type } = stripped(webp(1));
    expect(type).toBe("image/webp");
    for (const gone of ["EXIF", "XMP ", "Jane", "Cam", "GPS", "ZZZZ", "trailer"]) expect(has(bytes, gone)).toBe(false);
    for (const kept of ["VP8X", "ICCP", "VP8L"]) expect(has(bytes, kept)).toBe(true);
    // VP8X keeps its ICC flag (0x20) and loses Exif (0x08) and XMP (0x04).
    expect(bytes[20]).toBe(0x20);
    expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(bytes.byteLength - 8);
  });

  test("keeps a turned picture's orientation in an EXIF chunk and its flag", () => {
    const { bytes } = stripped(webp(3));
    expect(bytes[20]).toBe(0x28);
    const at = Buffer.from(bytes).indexOf("EXIF");
    expect(orientationOf(bytes.subarray(at + 8))).toBe(3);
    expect(has(bytes, "GPS")).toBe(false);
    expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(bytes.byteLength - 8);
  });

  test("of somebody else's loses its colour profile too", () => {
    const result = stripFoundWebp(webp(3));
    if (!result.ok) throw new Error(result.reason);
    const { bytes } = result;
    for (const gone of ["ICCP", "profile", "Cam", "GPS", "Jane"]) expect(has(bytes, gone)).toBe(false);
    for (const kept of ["VP8X", "VP8L", "pixels", "EXIF"]) expect(has(bytes, kept)).toBe(true);
    expect(bytes[20]).toBe(0x08);
    expect(new DataView(bytes.buffer).getUint32(4, true)).toBe(bytes.byteLength - 8);
    expect(stripFoundWebp(jpeg(1))).toEqual({ ok: false, reason: "unsupported" });
  });

  test("refuses a chunk that runs past the file", () => {
    const body = join(text("WEBP"), text("VP8L"), le32(400), text("short"));
    expect(stripMetadata(join(text("RIFF"), le32(body.byteLength), body))).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("any file", () => {
  test("refuses what is not JPEG, PNG, WebP or AVIF", () => {
    expect(stripMetadata(text("GIF89a..."))).toEqual({ ok: false, reason: "unsupported" });
    expect(stripMetadata(new Uint8Array())).toEqual({ ok: false, reason: "unsupported" });
  });

  test("reads orientation from either byte order and ignores values outside 1 to 8", () => {
    expect(orientationOf(cameraExif(5))).toBe(5);
    expect(orientationOf(orientationTiff(7))).toBe(7);
    expect(orientationOf(cameraExif(9))).toBe(1);
    expect(orientationOf(text("II*\0\xff\xff\xff\x7f"))).toBe(1);
  });
});

/** An ISO base media box, and a full box (version, then three flag bytes). */
const box = (type: string, ...payload: (Uint8Array | readonly number[])[]) => {
  const body = join(...payload);
  return join(be32(body.byteLength + 8), text(type), body);
};
const fullBox = (type: string, version: number, ...payload: (Uint8Array | readonly number[])[]) =>
  box(type, [version, 0, 0, 0], ...payload);

/**
 * A still AVIF's structure with every kind of metadata, built from the box layouts libheif reads (avif.ts): a primary
 * item (1), Exif (2), XMP (3), a thumbnail of the primary item (4), a plain-text `mime` item (5), a `uuid` box with
 * XMP, an `xml ` box in `meta` and a `udes` description property. The item data sits in `mdat`, before `meta`.
 */
function avif(options: { moov?: boolean; exifInIdat?: boolean } = {}): Uint8Array {
  const ftyp = box("ftyp", text("avif"), [0, 0, 0, 0], text("mif1avif"));
  const data = [
    text("PRIMARY"),
    join([0, 0, 0, 0], text("MM\0*\0\0\0\x08SecretCam")),
    text("<x>Jane</x>"),
    text("THUMB"),
    text("a note"),
  ];
  const mdatStart = ftyp.byteLength + 8;
  const offsets = data.map((_, i) => mdatStart + data.slice(0, i).reduce((sum, part) => sum + part.byteLength, 0));
  const mdat = box("mdat", ...data);
  const infe = (id: number, type: string, ...rest: Uint8Array[]) =>
    fullBox("infe", 2, be16(id), [0, 0], text(type), text("\0"), ...rest);
  const iloc = fullBox(
    "iloc",
    1,
    [0x44, 0x00],
    be16(data.length),
    ...data.map((part, i) => {
      const inIdat = options.exifInIdat === true && i === 1;
      return join(
        be16(i + 1),
        [0, inIdat ? 1 : 0],
        [0, 0],
        be16(1),
        be32(inIdat ? 0 : (offsets[i] ?? 0)),
        be32(part.byteLength),
      );
    }),
  );
  const meta = fullBox(
    "meta",
    0,
    fullBox("hdlr", 0, [0, 0, 0, 0], text("pict"), new Uint8Array(12), [0]),
    fullBox("pitm", 0, be16(1)),
    fullBox(
      "iinf",
      0,
      be16(5),
      infe(1, "av01"),
      infe(2, "Exif"),
      infe(3, "mime", text("application/rdf+xml\0")),
      infe(4, "av01"),
      infe(5, "mime", text("text/plain\0")),
    ),
    iloc,
    fullBox("iref", 0, box("thmb", be16(4), be16(1), be16(1))),
    box(
      "iprp",
      box("ipco", fullBox("ispe", 0, be32(1), be32(1)), box("udes", text("Holiday at Jane's"))),
      fullBox("ipma", 0, be32(0)),
    ),
    box("xml ", text("<creator>Jane</creator>")),
  );
  const extra = options.moov === true ? [box("moov", text("frames"))] : [];
  return join(ftyp, mdat, meta, box("uuid", text("XMP uuid Jane")), ...extra);
}

describe("AVIF", () => {
  test("blanks the metadata items, the thumbnail and unknown boxes in place, and keeps the picture's data", () => {
    const input = avif();
    const { bytes, type } = stripped(input);
    expect(type).toBe("image/avif");
    expect(bytes.byteLength).toBe(input.byteLength);
    for (const gone of ["SecretCam", "Jane", "THUMB", "a note", "uuid", "xml ", "udes", "Holiday"]) {
      expect(has(bytes, gone)).toBe(false);
    }
    for (const kept of ["PRIMARY", "ftyp", "mdat", "iloc", "iinf", "iref", "ispe", "hdlr", "pitm"]) {
      expect(has(bytes, kept)).toBe(true);
    }
    // The Exif item becomes an empty Exif block: a zero offset, then a big-endian TIFF header with no entries.
    const exifAt = Buffer.from(input).indexOf("MM\0*") - 4;
    expect([...bytes.subarray(exifAt, exifAt + 8)]).toEqual([0, 0, 0, 0, 0x4d, 0x4d, 0x00, 0x2a]);
  });

  test("refuses a sequence as a moving picture, and an item placed where it cannot be overwritten", () => {
    expect(stripMetadata(avif({ moov: true }))).toEqual({ ok: false, reason: "animated" });
    // Exif placed in an `idat` the file does not have.
    expect(stripMetadata(avif({ exifInIdat: true }))).toEqual({ ok: false, reason: "unreadable" });
    const whole = avif();
    expect(stripMetadata(whole.subarray(0, whole.byteLength - 4))).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("moving pictures and odd files", () => {
  test("an animated PNG or WebP is refused as one", () => {
    const sig = text("\x89PNG\r\n\x1a\n");
    const apng = join(
      sig,
      pngChunk("IHDR", text("h")),
      pngChunk("acTL", new Uint8Array(8)),
      pngChunk("IDAT", text("p")),
    );
    expect(stripMetadata(apng)).toEqual({ ok: false, reason: "animated" });
    const body = join(
      text("WEBP"),
      webpChunk("VP8X", Uint8Array.of(0x02, 0, 0, 0, 1, 0, 0, 1, 0, 0)),
      webpChunk("ANIM", new Uint8Array(6)),
    );
    expect(stripMetadata(join(text("RIFF"), le32(body.byteLength), body))).toEqual({ ok: false, reason: "animated" });
  });

  test("a WebP whose last chunk lacks its padding byte comes out padded, with orientation after it", () => {
    const body = join(
      text("WEBP"),
      webpChunk("VP8X", Uint8Array.of(0x08, 0, 0, 0, 1, 0, 0, 1, 0, 0)),
      webpChunk("EXIF", cameraExif(6)),
      text("VP8L"),
      le32(5),
      text("odd!!"),
    );
    const { bytes } = stripped(join(text("RIFF"), le32(body.byteLength), body));
    expect(bytes.byteLength % 2).toBe(0);
    const exif = Buffer.from(bytes).indexOf("EXIF");
    expect(exif % 2).toBe(0);
    expect(orientationOf(bytes.subarray(exif + 8))).toBe(6);
  });

  test("only the first Exif block's orientation counts, even when it is upright", () => {
    const second = segment(0xe1, join(text("Exif\0\0"), cameraExif(6)));
    const input = jpeg(1);
    const withSecond = join(
      input.subarray(0, 2),
      segment(0xe1, join(text("Exif\0\0"), cameraExif(1))),
      second,
      input.subarray(2),
    );
    const { bytes } = stripped(withSecond);
    expect([...bytes.subarray(0, 4)]).not.toEqual([0xff, 0xd8, 0xff, 0xe1]);
  });

  test("a JPEG's JPGn and reserved marker segments are dropped", () => {
    const input = jpeg(1);
    const withJpgn = join(input.subarray(0, 2), segment(0xf0, text("JPGn payload")), input.subarray(2));
    expect(has(stripped(withJpgn).bytes, "JPGn payload")).toBe(false);
  });
});
