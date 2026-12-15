import { expect, test } from "bun:test";
import { MsgType } from "matrix-js-sdk/lib/matrix.js";
import { ATTACHMENT_MAX } from "../domain/conversations.ts";
import { decryptFile, encryptFile, fileOf, inlineType, prepare, sniffType } from "./attachments.ts";

const text = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0));
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.byteLength);
  new DataView(out.buffer).setUint32(0, data.byteLength);
  out.set(text(type), 4);
  out.set(data, 8);
  return out;
};
/** A PNG whose tEXt chunk says where it was taken. */
const located = Uint8Array.from([
  ...text("\x89PNG\r\n\x1a\n"),
  ...chunk("IHDR", text("header-13-byt")),
  ...chunk("tEXt", text("GPS\x0051.5N 0.1W")),
  ...chunk("IDAT", text("pixels")),
  ...chunk("IEND", new Uint8Array()),
]);
const has = (bytes: Uint8Array, value: string) => Buffer.from(bytes).includes(Buffer.from(text(value)));

test("a file encrypts to other bytes and decrypts back with its keys", async () => {
  const plain = crypto.getRandomValues(new Uint8Array(100_000));
  const { data, keys } = await encryptFile(plain);
  expect(data.byteLength).toBe(plain.byteLength);
  expect(Buffer.from(data).equals(Buffer.from(plain))).toBe(false);
  const file = { url: "mxc://unset.test/abc", ...keys };
  expect(await decryptFile(data, file)).toEqual(plain);
  expect([keys.v, keys.key.alg, keys.key.kty, typeof keys.iv, typeof keys.hashes.sha256]).toEqual([
    "v2",
    "A256CTR",
    "oct",
    "string",
    "string",
  ]);
});

test("ciphertext that does not match its SHA-256 is refused", async () => {
  const { data, keys } = await encryptFile(text("a photo"));
  const file = { url: "mxc://unset.test/abc", ...keys };
  const changed = data.slice();
  changed[0] = (changed[0] ?? 0) ^ 1;
  expect(await decryptFile(changed, file).catch(() => "refused")).toBe("refused");
  const other = await encryptFile(text("a photo"));
  expect(await decryptFile(data, { ...file, hashes: other.keys.hashes }).catch(() => "refused")).toBe("refused");
});

test("only an encrypted file block is a file; a bare url is not", async () => {
  const { keys } = await encryptFile(text("x"));
  const file = { url: "mxc://unset.test/abc", ...keys };
  expect(fileOf({ msgtype: "m.file", body: "a.pdf", file })).toEqual(file);
  expect(fileOf({ msgtype: "m.image", body: "a.png", url: "mxc://unset.test/abc" })).toBeNull();
  expect(fileOf({ msgtype: "m.image", body: "a.png", url: "mxc://unset.test/abc", file })).toBeNull();
  expect(fileOf({ msgtype: "m.file", body: "a.pdf", file: { ...file, url: "https://example.com/a" } })).toBeNull();
  expect(fileOf({ msgtype: "m.file", body: "a.pdf", file: { ...file, hashes: {} } })).toBeNull();
});

test("only a JPEG, PNG, WebP or AVIF m.image shows inline; never SVG", () => {
  expect(inlineType({ msgtype: "m.image", info: { mimetype: "image/png" } })).toBe("image/png");
  expect(inlineType({ msgtype: "m.image", info: { mimetype: "image/svg+xml" } })).toBeNull();
  expect(inlineType({ msgtype: "m.file", info: { mimetype: "image/png" } })).toBeNull();
  expect(inlineType({ msgtype: "m.image" })).toBeNull();
});

test("a picture goes without its metadata, anything else as it is, nothing past 25 MiB", () => {
  const picture = prepare(located);
  expect(picture).toMatchObject({ ok: true, msgtype: MsgType.Image, mimetype: "image/png" });
  expect(picture.ok && has(picture.bytes, "51.5N")).toBe(false);
  const svg = text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  expect(prepare(svg)).toEqual({ ok: true, bytes: svg, msgtype: MsgType.File, mimetype: "application/octet-stream" });
  // A PNG that does not parse is refused, never sent with what it holds.
  expect(prepare(located.slice(0, 30))).toEqual({ ok: false, reason: "picture_refused" });
  expect(prepare(new Uint8Array(ATTACHMENT_MAX + 1))).toEqual({ ok: false, reason: "too_large" });
});

/** An ISO-BMFF file's first box: `ftyp` with these brands, the major one first. */
const ftyp = (major: string, ...compatible: string[]) => {
  const brands = [major, "\0\0\0\0", ...compatible].join("");
  const box = new Uint8Array(8 + brands.length);
  new DataView(box.buffer).setUint32(0, box.byteLength);
  box.set(text(`ftyp${brands}`), 4);
  return new Uint8Array([...box, ...new Uint8Array(64)]);
};

test("any container that can carry where it was taken is refused before it is sent, whatever its brand", () => {
  const carriers = [
    ftyp("heic", "mif1", "heic"),
    ftyp("mif1"),
    ftyp("isom", "iso2", "avc1", "mp41"),
    ftyp("qt  ", "qt  "),
    ftyp("XAVC"),
    ftyp("crx "),
    text("\0\0\0\x08moov"),
    text("\0\0\0\x08wide\0\0\0\0mdat"),
    text("\0\0\0\x0cjP  \r\n\x87\n"),
    text("\0\0\0\x0cJXL \r\n\x87\n"),
    new Uint8Array([0xff, 0x0a, 0, 0]),
    new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
    text("RIFF\0\0\0\0AVI LIST"),
    new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0]),
    new Uint8Array([0x4d, 0x4d, 0, 0x2a]),
    text("IIRO\x08\0\0\0"),
    text("IIU\0\x08\0\0\0"),
    text("FUJIFILMCCD-RAW 0201"),
    text("GIF89a\x01\x00\x01\x00"),
  ];
  for (const bytes of carriers) expect(prepare(bytes)).toEqual({ ok: false, reason: "location_risk" });
  expect(sniffType(ftyp("mif1", "avif"))).toBe("image/avif");
  expect(sniffType(ftyp("mif1", "heic"))).toBeNull();
  // A PDF is neither, and goes as a file.
  expect(prepare(text("%PDF-1.7\n"))).toMatchObject({ ok: true, msgtype: MsgType.File });
});

test("the four inline pictures are known by their bytes, so a claimed type that does not match is no picture", () => {
  expect(sniffType(located)).toBe("image/png");
  expect(sniffType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(sniffType(text("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  expect(sniffType(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
  expect(sniffType(new Uint8Array(0))).toBeNull();
});
