import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import {
  createImageUploads,
  type DraftStore,
  type ImageConverter,
  type PictureCheck,
  type StartedDraft,
  skipCheckForTestAccounts as clears,
  uploadsAllowed,
} from "./upload.ts";
import type { FileHashes } from "./contracts.ts";
import { fileKey } from "./found-pictures.ts";
import type { PictureScreen } from "./safety.ts";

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
const pdqs = [{ hash: "0".repeat(64), quality: 100 }];
const converts: ImageConverter = () => Promise.resolve({ ok: true, image, pdqs });
const passes: PictureScreen = () => Promise.resolve("clear");
const context = { at: new Date("2026-12-10T00:00:00Z") };
const signedIn = () => Promise.resolve(true);
/** A store that keeps every draft, and what it was given to keep. */
function storing(kept: unknown[] = []): DraftStore {
  const keep: StartedDraft["keep"] = (file) => (
    kept.push(file),
    Promise.resolve({ ok: true, id: "11111111-1111-4111-8111-111111111111" })
  );
  return {
    start: () => Promise.resolve({ ok: true, draft: { keep, giveBack: () => Promise.resolve() } }),
    take: () => Promise.resolve(undefined),
  };
}
const keeps = storing();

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
    const uploads = createImageUploads({ check: clears, convert: converts, screen: passes, drafts: keeps });
    expect(uploads.open).toBe(true);
    expect(await uploads.upload(did, image.webp, context, signedIn)).toEqual({
      ok: true,
      draft: { id: "11111111-1111-4111-8111-111111111111", width: 10, height: 20 },
    });
  });

  test("a_missing_check_worker_or_store_takes_none", async () => {
    for (const uploads of [
      createImageUploads({ check: undefined, convert: converts, screen: passes, drafts: keeps }),
      createImageUploads({ check: clears, convert: undefined, screen: passes, drafts: keeps }),
      createImageUploads({ check: clears, convert: converts, screen: undefined, drafts: keeps }),
      createImageUploads({ check: clears, convert: converts, screen: passes, drafts: undefined }),
    ]) {
      expect(uploads.open).toBe(false);
      expect(await uploads.upload(did, image.webp, context, signedIn)).toEqual({ ok: false, code: "uploads_off" });
    }
  });

  test("the_worker_refusal_the_daily_limit_and_a_store_outage_are_codes", async () => {
    const refuses: ImageConverter = () => Promise.resolve({ ok: false, code: "animated" });
    const full: DraftStore = { ...keeps, start: () => Promise.resolve({ ok: false, code: "too_many" }) };
    const down: DraftStore = { ...keeps, start: () => Promise.reject(new Error("down")) };
    const run = (convert: ImageConverter, drafts: DraftStore) =>
      createImageUploads({ check: clears, convert, screen: passes, drafts }).upload(did, image.webp, context, signedIn);
    expect(await run(refuses, keeps)).toEqual({ ok: false, code: "animated" });
    expect(await run(converts, full)).toEqual({ ok: false, code: "too_many" });
    expect(await run(converts, down)).toEqual({ ok: false, code: "unavailable" });
    expect(await run(() => Promise.reject(new Error("down")), keeps)).toEqual({ ok: false, code: "unavailable" });
  });

  test("the_check_fails_closed_before_the_worker_sees_the_picture", async () => {
    let converted = 0;
    const counts: ImageConverter = (bytes) => (converted++, converts(bytes));
    const run = (check: PictureCheck) =>
      createImageUploads({ check, convert: counts, screen: passes, drafts: keeps }).upload(
        did,
        image.webp,
        context,
        signedIn,
      );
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
    const uploads = createImageUploads({ check: clears, convert: counts, screen: passes, drafts: keeps });
    expect((await uploads.reuse(did, { ...image, webp: tagged }, context, signedIn)).ok).toBe(true);
    expect(await uploads.reuse(did, { ...image, webp: text("not a picture") }, context, signedIn)).toEqual({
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
    const uploads = createImageUploads({ check, convert, screen: passes, drafts: keeps });
    expect((await uploads.upload(did, tagged, context, signedIn)).ok).toBe(true);
    expect(seen).toHaveLength(2);
    for (const bytes of seen) {
      expect(Buffer.from(bytes).includes("GPS")).toBe(false);
      expect(Buffer.from(bytes).includes("pixels")).toBe(true);
    }
  });

  test("an_upload_that_cannot_be_stripped_is_refused_before_the_check", async () => {
    let checked = 0;
    const check: PictureCheck = (...args) => (checked++, clears(...args));
    const uploads = createImageUploads({ check, convert: converts, screen: passes, drafts: keeps });
    expect(await uploads.upload(did, text("not a picture"), context, signedIn)).toEqual({
      ok: false,
      code: "unsupported",
    });
    expect(await uploads.upload(did, text("RIFF\0\0\0\0WEBP"), context, signedIn)).toEqual({
      ok: false,
      code: "unreadable",
    });
    expect(checked).toBe(0);
  });

  test("a_library_picture_is_checked_screened_and_kept_as_it_is", async () => {
    const other = { webp: Uint8Array.of(9), width: 1, height: 1 };
    const hashes: ImageConverter = () => Promise.resolve({ ok: true, image: other, pdqs });
    const put: unknown[] = [];
    const drafts = storing(put);
    const screened: unknown[] = [];
    const screen: PictureScreen = (upload) => (screened.push(upload.pdqs), Promise.resolve("clear"));
    const reuse = (check: PictureCheck) =>
      createImageUploads({ check, convert: hashes, screen, drafts }).reuse(did, image, context, signedIn);
    expect(await reuse(clears)).toEqual({
      ok: true,
      draft: { id: "11111111-1111-4111-8111-111111111111", width: 10, height: 20 },
    });
    expect(put).toEqual([image]);
    expect(screened).toEqual([pdqs]);
    expect(await reuse(() => Promise.resolve("refused"))).toEqual({ ok: false, code: "refused" });
  });

  test("the_screen_runs_last_on_the_converted_file_and_a_match_keeps_nothing", async () => {
    const order: string[] = [];
    const seen: unknown[] = [];
    const check: PictureCheck = (...args) => (order.push("check"), clears(...args));
    const convert: ImageConverter = (bytes) => (order.push("convert"), converts(bytes));
    const put: unknown[] = [];
    const drafts = storing(put);
    const run = (screen: PictureScreen) =>
      createImageUploads({ check, convert, screen, drafts }).upload(did, image.webp, context, signedIn);
    const refuses: PictureScreen = (upload) => (order.push("screen"), seen.push(upload), Promise.resolve("refused"));
    expect(await run(refuses)).toEqual({ ok: false, code: "refused" });
    expect(order).toEqual(["check", "convert", "screen"]);
    expect(seen).toEqual([{ did, image, pdqs, context }]);
    expect(await run(() => Promise.reject(new Error("down")))).toEqual({ ok: false, code: "unavailable" });
    expect(put).toEqual([]);
  });

  describe("a draft that is saved", () => {
    const hashed = { file: fileKey(image.webp), pdqs };
    /** The draft `one`, as an upload kept it, and what its save leaves in `rows`. */
    function saving(hashes: FileHashes | undefined, keep?: () => Promise<void>) {
      const rows: unknown[] = [];
      let away = false;
      const drafts: DraftStore = {
        ...keeps,
        take: async (owner, id) => {
          if (away) throw new Error("away");
          return owner === did && id === "one" ? { ...image, hashes } : undefined;
        },
      };
      const uploads = createImageUploads({
        check: clears,
        convert: converts,
        screen: passes,
        drafts,
        hashes: { keep: keep ?? (async (...row) => void rows.push(row)) },
      });
      return { uploads, rows, goAway: () => (away = true) };
    }

    test("has the hashes of the file that was kept", async () => {
      const kept: unknown[] = [];
      const keep: StartedDraft["keep"] = async (...args) => (kept.push(args.slice(0, 2)), { ok: true, id: "one" });
      const drafts: DraftStore = {
        ...keeps,
        start: async () => ({ ok: true, draft: { keep, giveBack: async () => undefined } }),
      };
      const uploads = createImageUploads({ check: clears, convert: converts, screen: passes, drafts });
      expect((await uploads.upload(did, image.webp, context, signedIn)).ok).toBe(true);
      expect(kept).toEqual([[image, hashed]]);
    });

    test("leaves its hashes, also when the drafts are gone by then, and none before", async () => {
      const { uploads, rows, goAway } = saving(hashed);
      const draft = await uploads.draft(did, "one");
      if (draft === undefined || draft === "unavailable") throw new Error("no draft");
      goAway();
      expect(await uploads.draft(did, "one")).toBe("unavailable");
      expect(rows).toEqual([]);
      await draft.saved();
      expect(rows).toEqual([[hashed.file, pdqs]]);
    });

    test("is saved all the same without hashes, and when nobody can keep them", async () => {
      const without = saving(undefined);
      const draft = await without.uploads.draft(did, "one");
      expect(draft).toMatchObject(image);
      if (typeof draft === "object") await draft.saved();
      expect(without.rows).toEqual([]);
      const down = await saving(hashed, () => Promise.reject(new Error("down"))).uploads.draft(did, "one");
      expect(typeof down === "object" ? await down.saved() : "no draft").toBeUndefined();
    });
  });

  /** A day of `most` pictures, and what `send` answers for each picture and how often the worker had one. */
  async function day(most: number, tries: number, answer: Awaited<ReturnType<ImageConverter>>) {
    let [used, converted] = [0, 0];
    const drafts: DraftStore = {
      ...keeps,
      start: async (owner) => {
        if (used >= most) return { ok: false, code: "too_many" };
        used += 1;
        const started = await keeps.start(owner);
        return started.ok ? { ok: true, draft: { ...started.draft, giveBack: async () => void (used -= 1) } } : started;
      },
    };
    const convert: ImageConverter = () => (converted++, Promise.resolve(answer));
    const uploads = createImageUploads({ check: clears, convert, screen: passes, drafts });
    const codes: unknown[] = [];
    for (let i = 0; i < tries; i += 1) {
      const sent = await (i % 2 === 0
        ? uploads.upload(did, image.webp, context, signedIn)
        : uploads.reuse(did, image, context, signedIn));
      codes.push(sent.ok || sent.code);
    }
    return { codes, converted };
  }

  test("a_picture_the_worker_refuses_or_fails_on_counts_for_the_day", async () => {
    for (const code of ["too_detailed", "unavailable"] as const) {
      expect(await day(2, 4, { ok: false, code })).toEqual({
        codes: [code, code, "too_many", "too_many"],
        converted: 2,
      });
    }
  });

  test("a_picture_the_worker_had_no_place_for_does_not", async () => {
    expect(await day(1, 3, { ok: false, code: "busy" })).toEqual({ codes: ["busy", "busy", "busy"], converted: 3 });
  });
});
