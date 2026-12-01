// The drawing port over the real @unset-sh/avatar and @unset-sh/rendering: four 512 x 512 PNGs for a DID, the same
// bytes every time, a different picture for each shape and theme.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { drawAvatar } from "./draw.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Width and height from the PNG's IHDR chunk, which follows the signature (https://www.w3.org/TR/png-3/#11IHDR). */
function size(png: Uint8Array): [number, number] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

describe("drawing the generated avatar", () => {
  test("four 512 x 512 PNGs, each different, the same bytes for the same DID", async () => {
    const first = await drawAvatar(DID);
    const again = await drawAvatar(DID);
    expect(first).not.toBeNull();
    expect(again).toEqual(first);
    const pictures = Object.values(first ?? {});
    expect(pictures).toHaveLength(4);
    for (const png of pictures) {
      expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
      expect(size(png)).toEqual([512, 512]);
    }
    expect(new Set(pictures.map((png) => Buffer.from(png).toString("base64"))).size).toBe(4);
  });

  test("another DID draws other pictures", async () => {
    const mine = await drawAvatar(DID);
    const theirs = await drawAvatar("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did);
    expect(theirs?.circleDark).not.toEqual(mine?.circleDark);
  });
});
