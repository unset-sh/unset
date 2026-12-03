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
