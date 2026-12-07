import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import {
  createImageUploads,
  type DraftStore,
  type ImageConverter,
  type PictureCheck,
  skipCheckForTestAccounts as clears,
  uploadsAllowed,
} from "./upload.ts";

const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const text = (value: string) => new TextEncoder().encode(value);
const le32 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24);
const chunk = (type: string, data: Uint8Array) =>
  Buffer.concat([
    text(type),
    le32(data.byteLength),
    data,
    data.byteLength % 2 === 1 ? Uint8Array.of(0) : new Uint8Array(),
  ]);
function webp(...chunks: Uint8Array[]): Uint8Array {
  const body = Buffer.concat([text("WEBP"), ...chunks]);
  return new Uint8Array(Buffer.concat([text("RIFF"), le32(body.byteLength), body]));
}
const image = { webp: webp(chunk("VP8L", text("pixels"))), width: 10, height: 20 };
const converts: ImageConverter = () => Promise.resolve({ ok: true, image });
const keeps: DraftStore = {
  put: () => Promise.resolve({ ok: true, id: "11111111-1111-4111-8111-111111111111" }),
  take: () => Promise.resolve(undefined),
};

describe("uploadsAllowed", () => {
  test("only_test_origins_take_uploads", () => {
    for (const origin of ["http://127.0.0.1:8080", "http://localhost:5173", "https://unset.test"]) {
      expect(uploadsAllowed(origin)).toBe(true);
    }
    expect(uploadsAllowed("https://staging.unset.sh", true)).toBe(true);
    expect(uploadsAllowed("https://staging.unset.sh/", true)).toBe(false);
    for (const origin of [
      "https://unset.sh",
      "https://staging.unset.sh",
      "https://staging.unset.sh.evil",
      "https://x.test.evil",
      "https://staging.unset.sh/",
      "not a url",
    ]) {
      expect(uploadsAllowed(origin)).toBe(false);
    }
  });
});

describe("createImageUploads", () => {
  test("a_picture_becomes_a_draft", async () => {
    const uploads = createImageUploads({ check: clears, convert: converts, drafts: keeps });
    expect(uploads.open).toBe(true);
    expect(await uploads.upload(did, image.webp)).toEqual({
      ok: true,
      draft: { id: "11111111-1111-4111-8111-111111111111", width: 10, height: 20 },
    });
  });

  test("a_missing_check_worker_or_store_takes_none", async () => {
    for (const uploads of [
      createImageUploads({ check: undefined, convert: converts, drafts: keeps }),
      createImageUploads({ check: clears, convert: undefined, drafts: keeps }),
      createImageUploads({ check: clears, convert: converts, drafts: undefined }),
    ]) {
      expect(uploads.open).toBe(false);
      expect(await uploads.upload(did, image.webp)).toEqual({ ok: false, code: "uploads_off" });
    }
  });

  test("the_worker_refusal_the_daily_limit_and_a_store_outage_are_codes", async () => {
    const refuses: ImageConverter = () => Promise.resolve({ ok: false, code: "animated" });
    const full: DraftStore = { ...keeps, put: () => Promise.resolve({ ok: false }) };
    const down: DraftStore = { ...keeps, put: () => Promise.reject(new Error("down")) };
    const run = (convert: ImageConverter, drafts: DraftStore) =>
      createImageUploads({ check: clears, convert, drafts }).upload(did, image.webp);
    expect(await run(refuses, keeps)).toEqual({ ok: false, code: "animated" });
    expect(await run(converts, full)).toEqual({ ok: false, code: "too_many" });
    expect(await run(converts, down)).toEqual({ ok: false, code: "unavailable" });
    expect(await run(() => Promise.reject(new Error("down")), keeps)).toEqual({ ok: false, code: "unavailable" });
  });

  test("the_check_fails_closed_before_the_worker_sees_the_picture", async () => {
    let converted = 0;
    const counts: ImageConverter = (bytes) => (converted++, converts(bytes));
    const run = (check: PictureCheck) =>
      createImageUploads({ check, convert: counts, drafts: keeps }).upload(did, image.webp);
    expect(await run(() => Promise.resolve("refused"))).toEqual({ ok: false, code: "refused" });
    expect(await run(() => Promise.resolve("unavailable"))).toEqual({ ok: false, code: "unavailable" });
    expect(await run(() => Promise.reject(new Error("down")))).toEqual({ ok: false, code: "unavailable" });
    expect(converted).toBe(0);
  });

  test("a_library_picture_another_app_left_metadata_in_is_converted", async () => {
    const tagged = webp(
      chunk("VP8X", Uint8Array.of(8, 0, 0, 0, 1, 0, 0, 1, 0, 0)),
      chunk("VP8L", text("pixels")),
      chunk("EXIF", text("Exif\0\0GPS")),
    );
    const sent: Uint8Array[] = [];
    const counts: ImageConverter = (bytes) => (sent.push(bytes), converts(bytes));
    const uploads = createImageUploads({ check: clears, convert: counts, drafts: keeps });
    expect((await uploads.reuse(did, { ...image, webp: tagged })).ok).toBe(true);
    expect(await uploads.reuse(did, { ...image, webp: text("not a picture") })).toEqual({
      ok: false,
      code: "unsupported",
    });
    expect(sent).toHaveLength(1);
    expect(Buffer.from(sent[0] ?? []).includes("GPS")).toBe(false);
  });

  test("an_upload_reaches_the_check_and_the_worker_without_its_metadata", async () => {
    const tagged = webp(
      chunk("VP8X", Uint8Array.of(8, 0, 0, 0, 1, 0, 0, 1, 0, 0)),
      chunk("VP8L", text("pixels")),
      chunk("EXIF", text("Exif\0\0GPS")),
    );
    const seen: Uint8Array[] = [];
    const check: PictureCheck = (_did, bytes) => (seen.push(bytes), clears(_did, bytes));
    const convert: ImageConverter = (bytes) => (seen.push(bytes), converts(bytes));
    const uploads = createImageUploads({ check, convert, drafts: keeps });
    expect((await uploads.upload(did, tagged)).ok).toBe(true);
    expect(seen).toHaveLength(2);
    for (const bytes of seen) {
      expect(Buffer.from(bytes).includes("GPS")).toBe(false);
      expect(Buffer.from(bytes).includes("pixels")).toBe(true);
    }
  });

  test("an_upload_that_cannot_be_stripped_is_refused_before_the_check", async () => {
    let checked = 0;
    const check: PictureCheck = (...args) => (checked++, clears(...args));
    const uploads = createImageUploads({ check, convert: converts, drafts: keeps });
    expect(await uploads.upload(did, text("not a picture"))).toEqual({ ok: false, code: "unsupported" });
    expect(await uploads.upload(did, text("RIFF\0\0\0\0WEBP"))).toEqual({ ok: false, code: "unreadable" });
    expect(checked).toBe(0);
  });

  test("a_library_picture_is_checked_and_kept_as_it_is", async () => {
    let converted = 0;
    const counts: ImageConverter = (bytes) => (converted++, converts(bytes));
    const reuse = (check: PictureCheck) =>
      createImageUploads({ check, convert: counts, drafts: keeps }).reuse(did, image);
    expect(await reuse(clears)).toEqual({
      ok: true,
      draft: { id: "11111111-1111-4111-8111-111111111111", width: 10, height: 20 },
    });
    expect(await reuse(() => Promise.resolve("refused"))).toEqual({ ok: false, code: "refused" });
    expect(converted).toBe(0);
  });
});
