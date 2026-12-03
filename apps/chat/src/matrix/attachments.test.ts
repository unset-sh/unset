import { expect, test } from "bun:test";
import { MsgType } from "matrix-js-sdk/lib/matrix.js";
import { ATTACHMENT_MAX } from "../core/conversations.ts";
import { decryptFile, encryptFile, fileOf, inlineType, prepare } from "./attachments.ts";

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
