// A picture stripped on the device (@unset-sh/picture-metadata) is the one this worker then reads: here, real files
// from libvips for each format the worker takes, with a camera's Exif, a GPS position, XMP and a colour profile.
// Stripping must leave every pixel as it was, keep the orientation and the colour profile, remove the rest, and leave
// a file the worker still converts.
import { describe, expect, test } from "bun:test";
import { stripMetadata } from "@unset-sh/picture-metadata";
import sharp, { type Sharp } from "sharp";
import { convert } from "./convert.ts";

const XMP =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="Jane Example"/></rdf:RDF></x:xmpmeta>';

/** A varied pattern (so a changed pixel shows), turned by its orientation tag, with every kind of metadata. */
const WIDTH = 64;
const HEIGHT = 48;
const PIXELS = Buffer.from(Array.from({ length: WIDTH * HEIGHT * 3 }, (_, i) => (i * 37) % 256));
const photo = () =>
  sharp(PIXELS, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
    .withMetadata({ orientation: 6 })
    .withExif({ IFD0: { Make: "SecretCam", Copyright: "Jane Example" }, IFD3: { GPSLatitudeRef: "N" } })
    .withXmp(XMP)
    .withIccProfile("p3");

const FORMATS: [string, (picture: Sharp) => Sharp][] = [
  ["JPEG", (picture) => picture.jpeg()],
  ["progressive JPEG", (picture) => picture.jpeg({ progressive: true })],
  ["PNG", (picture) => picture.png()],
  ["WebP", (picture) => picture.webp({ lossless: true })],
  ["AVIF", (picture) => picture.avif({ lossless: true })],
];

describe("a picture stripped before upload", () => {
  for (const [name, encode] of FORMATS) {
    test(`${name}: same pixels, orientation and colour profile, no other metadata, still converts`, async () => {
      const original = await encode(photo()).toBuffer();
      expect(original.includes("SecretCam")).toBe(true);
      const result = stripMetadata(new Uint8Array(original));
      if (!result.ok) throw new Error(result.reason);
      const bytes = Buffer.from(result.bytes);
      for (const secret of ["SecretCam", "Jane Example"]) expect(bytes.includes(secret)).toBe(false);

      const pixels = (file: Buffer) => sharp(file, { autoOrient: false }).raw().toBuffer();
      expect((await pixels(bytes)).equals(await pixels(original))).toBe(true);

      const before = await sharp(original).metadata();
      const after = await sharp(bytes).metadata();
      expect(after.orientation).toBe(before.orientation);
      expect(after.icc?.equals(before.icc ?? Buffer.alloc(0))).toBe(true);
      expect(after.xmp === undefined || !after.xmp.includes("Jane")).toBe(true);

      const converted = await convert(result.bytes);
      expect(converted.ok).toBe(true);
    });
  }
});

/** The boxes of `bytes[from, to)` by type, each as its whole bytes. */
function boxesIn(bytes: Buffer, from: number, to: number): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (let at = from; at < to; at += bytes.readUInt32BE(at)) {
    found.set(bytes.toString("latin1", at + 4, at + 8), bytes.subarray(at, at + bytes.readUInt32BE(at)));
  }
  return found;
}
const be16 = (value: number) => Buffer.from([value >>> 8, value & 255]);
const be32 = (value: number) => Buffer.from([value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const box = (type: string, ...body: Uint8Array[]) => {
  const all = Buffer.concat(body);
  return Buffer.concat([be32(all.byteLength + 8), Buffer.from(type), all]);
};
const FLAGS = Buffer.alloc(4);

/**
 * A 128 by 64 AVIF of two tiles, as phones and editors write large pictures: a `grid` item kept in `idat`, two AV1
 * items, and an Exif item in two extents (AV1 Image File Format v1.2.0, ISO/IEC 23008-12 section 6.6.2.3).
 */
async function gridAvif(): Promise<Buffer> {
  const tiles = await Promise.all(
    [40, 200].map((shade) =>
      sharp({ create: { width: 64, height: 64, channels: 3, background: { r: shade, g: 90, b: 160 } } })
        .avif({ quality: 80 })
        .toBuffer(),
    ),
  );
  const [first] = tiles as [Buffer, Buffer];
  const top = boxesIn(first, 0, first.byteLength);
  const meta = top.get("meta") as Buffer;
  const inside = boxesIn(meta, 12, meta.byteLength);
  const iprp = inside.get("iprp") as Buffer;
  const properties = boxesIn(boxesIn(iprp, 8, iprp.byteLength).get("ipco") as Buffer, 8, iprp.readUInt32BE(8));
  // A file from libvips holds one picture, so its `mdat` is that picture's data.
  const data = tiles.map((tile) => (boxesIn(tile, 0, tile.byteLength).get("mdat") as Buffer).subarray(8));
  const exif = Buffer.concat([
    Buffer.alloc(4),
    Buffer.from("MM\0*\0\0\0\x08\0\0\0\0\0\0SecretCam Jane Example", "latin1"),
  ]);
  const chunks = [...data, exif.subarray(0, 20), exif.subarray(20)];

  // Tiles are marked hidden, so a reader does not take them for pictures of their own.
  const infe = (id: number, type: string) =>
    box("infe", Buffer.from([2, 0, 0, type === "av01" ? 1 : 0]), be16(id), be16(0), Buffer.from(`${type}\0`));
  const size = (width: number) => box("ispe", FLAGS, be32(width), be32(64));
  const build = (mdat: number) => {
    const at = chunks.map((_, index) => mdat + chunks.slice(0, index).reduce((sum, part) => sum + part.byteLength, 0));
    const extent = (index: number) => [be32(at[index] as number), be32((chunks[index] as Buffer).byteLength)];
    const item = (id: number, method: number, ...extents: Buffer[][]) =>
      Buffer.concat([be16(id), be16(method), be16(0), be16(extents.length), ...extents.flat()]);
    return Buffer.concat([
      top.get("ftyp") as Buffer,
      box(
        "meta",
        FLAGS,
        inside.get("hdlr") as Buffer,
        box("pitm", FLAGS, be16(1)),
        box("iinf", FLAGS, be16(4), infe(1, "grid"), infe(2, "av01"), infe(3, "av01"), infe(4, "Exif")),
        box("iref", FLAGS, box("dimg", be16(1), be16(2), be16(2), be16(3)), box("cdsc", be16(4), be16(1), be16(1))),
        box(
          "iprp",
          box("ipco", size(128), size(64), properties.get("av1C") as Buffer, properties.get("pixi") as Buffer),
          box(
            "ipma",
            FLAGS,
            be32(3),
            ...[
              [1, 2, 1, 4],
              [2, 3, 2, 0x83, 4],
              [3, 3, 2, 0x83, 4],
            ].map(([id = 0, ...rest]) => Buffer.concat([be16(id), Buffer.from(rest)])),
          ),
        ),
        box("idat", Buffer.from([0, 0, 0, 1]), be16(128), be16(64)),
        box(
          "iloc",
          Buffer.from([1, 0, 0, 0, 0x44, 0]),
          be16(4),
          item(1, 1, [be32(0), be32(8)]),
          item(2, 0, extent(0)),
          item(3, 0, extent(1)),
          item(4, 0, extent(2), extent(3)),
        ),
      ),
      box("mdat", ...chunks),
    ]);
  };
  const length = build(0).byteLength - chunks.reduce((sum, part) => sum + part.byteLength, 0);
  return build(length);
}

test("an AVIF of tiles, with its metadata in pieces: same pixels, no metadata, still converts", async () => {
  const original = await gridAvif();
  const pixels = (file: Uint8Array) => sharp(file).raw().toBuffer({ resolveWithObject: true });
  const before = await pixels(original);
  expect([before.info.width, before.info.height]).toEqual([128, 64]);
  const result = stripMetadata(new Uint8Array(original));
  if (!result.ok) throw new Error(result.reason);
  for (const secret of ["SecretCam", "Jane"]) expect(Buffer.from(result.bytes).includes(secret)).toBe(false);
  expect((await pixels(result.bytes)).data.equals(before.data)).toBe(true);
  expect((await convert(result.bytes)).ok).toBe(true);
});
