// plain-form.ts: the pictures page's form with script off. The picture reaches backend without its metadata, its draft is
// kept, and every outcome is a redirect back to /me/pictures.
import { describe, expect, test } from "vitest";
import { receivePlainPicture } from "./plain-form.ts";
import { createUploadPlaces } from "./upload-places.ts";

const DRAFT = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 10, height: 10 };
const MARK = "camera-and-place";
const ascii = (value: string) => Array.from(value, (char) => char.charCodeAt(0));
const segment = (marker: number, payload: number[]) => [0xff, marker, 0, payload.length + 2, ...payload];

/** A JPEG whose Exif block holds MARK, then one scan. */
const JPEG = Uint8Array.from([
  0xff,
  0xd8,
  ...segment(0xe1, [...ascii("Exif\0\0"), ...ascii(MARK)]),
  ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]),
  0x12,
  0x34,
  0xff,
  0xd9,
]);

function post(bytes: Uint8Array<ArrayBuffer>) {
  const body = new FormData();
  body.append("picture", new File([bytes], "holiday.jpg", { type: "image/jpeg" }));
  return new Request("https://unset.test/me/images?then=pictures", { method: "POST", body });
}

async function send(
  bytes: Uint8Array<ArrayBuffer>,
  kept: { ok: true } | { ok: false; code: "picture.too_many" } = { ok: true },
) {
  const sent: Uint8Array[] = [];
  const keptDrafts: string[] = [];
  const answer = await receivePlainPicture({
    request: post(bytes),
    did: "did:plc:a",
    deadline: AbortSignal.timeout(5000),
    places: createUploadPlaces(),
    upload: async (picture) => {
      sent.push(new Uint8Array(await picture.arrayBuffer()));
      return { ok: true, draft: DRAFT };
    },
    keep: async (draft) => {
      keptDrafts.push(draft);
      return kept;
    },
  });
  return { answer, sent, keptDrafts };
}

describe("adding a picture with script off", () => {
  test("strips its metadata before backend, keeps the draft and goes back to the pictures", async () => {
    const { answer, sent, keptDrafts } = await send(JPEG);
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe("/me/pictures?added");
    expect(sent).toHaveLength(1);
    expect(Buffer.from(sent[0] ?? []).includes(Buffer.from(MARK))).toBe(false);
    expect(Buffer.from(JPEG).includes(Buffer.from(MARK))).toBe(true);
    expect(keptDrafts).toEqual([DRAFT.id]);
  });

  test("a file that does not parse never reaches backend and comes back as its refusal", async () => {
    const { answer, sent, keptDrafts } = await send(Uint8Array.of(0xff, 0xd8, 0xff, 0x00));
    expect(answer.headers.get("location")).toBe("/me/pictures?error=picture.unreadable");
    expect(sent).toHaveLength(0);
    expect(keptDrafts).toHaveLength(0);
  });

  test("a draft backend will not keep comes back as its refusal", async () => {
    const { answer } = await send(JPEG, { ok: false, code: "picture.too_many" });
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe("/me/pictures?error=picture.too_many");
  });
});
