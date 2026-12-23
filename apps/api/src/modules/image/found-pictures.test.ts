import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createFoundPictures } from "./found-pictures.ts";
import { parseHeldList } from "./safety.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const chunk = (type: string, data: Buffer) => {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type), size, data, Buffer.alloc(data.length % 2)]);
};
/** A WebP as another app may write it: whatever it likes in the colour profile. */
const body = Buffer.concat([
  Buffer.from("WEBP"),
  chunk("VP8X", Buffer.from([0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
  chunk("ICCP", Buffer.from("MARKER")),
  chunk("VP8L", Buffer.from("pixels")),
]);
const webp = new Uint8Array(chunk("RIFF", body));

test.each([
  ["with a list, the first time", "f".repeat(64), undefined],
  ["with a list, once its hashes are kept", "f".repeat(64), [{ hash: "0".repeat(64), quality: 100 }]],
  ["on a test origin with no list", "", undefined],
])("a WebP found on a server is shown without its colour profile, %s", async (_when, list, kept) => {
  const screen = createFoundPictures({
    list: parseHeldList(list),
    convert: async () =>
      ({
        ok: true,
        image: { webp: new Uint8Array(1), width: 1, height: 1 },
        pdqs: [{ hash: "0".repeat(64), quality: 100 }],
      }) as never,
    flag: undefined,
    verdicts: undefined,
    hashes: { get: async () => kept, keep: async () => undefined } as never,
  });
  const shown = await screen(webp, DID);
  if (!shown.ok) throw new Error(shown.reason);
  const bytes = Buffer.from(shown.bytes);
  expect(bytes.includes("MARKER")).toBe(false);
  expect(bytes.includes("pixels")).toBe(true);
});
