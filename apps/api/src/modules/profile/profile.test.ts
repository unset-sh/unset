// The profile's fields and the record they are written to: the fields sh.unset.actor.profile has, against the generated lexicon code.
import { describe, expect, test } from "bun:test";
import { chosenAvatar, readField } from "../../shared/records/profile.ts";
import { parseEdit, parseField, withAvatar, withEdit } from "./profile.ts";

const parseDisplayName = (raw: unknown) => parseField("displayName", raw);
const readDisplayName = (stored: unknown) => readField("displayName", stored);
const withDisplayName = (displayName: string, existing: unknown, now: string) =>
  withEdit({ displayName }, existing, now);

const NOW = "2026-11-24T02:00:00.000Z";

describe("parseDisplayName", () => {
  test("trims, and an empty name means remove it", () => {
    expect(parseDisplayName("  Alice Moreau ")).toEqual({ ok: true, value: "Alice Moreau" });
    expect(parseDisplayName("   ")).toEqual({ ok: true, value: "" });
  });

  test("a non-string is refused", () => {
    for (const raw of [7, null, undefined, ["a"], { a: 1 }]) {
      expect(parseDisplayName(raw)).toEqual({ ok: false, code: "text_invalid" });
    }
  });

  test("one line only, and no bidirectional control or invisible character", () => {
    for (const raw of ["a\nb", "a\u0000b", "Ali‮ce", "Ali⁧ce", "a​b", "a﻿b", "\ud800"]) {
      expect(parseDisplayName(raw)).toEqual({ ok: false, code: "text_invalid" });
    }
    expect(parseDisplayName("👩‍💻 Ada")).toEqual({ ok: true, value: "👩‍💻 Ada" });
  });

  test("graphemes and bytes are both limited, as the lexicon counts them", () => {
    expect(parseDisplayName("a".repeat(64))).toMatchObject({ ok: true });
    expect(parseDisplayName("a".repeat(65))).toEqual({ ok: false, code: "text_too_long" });
    // A family emoji is one grapheme of 18 bytes: 40 of them fit the grapheme limit but not the byte limit.
    expect(parseDisplayName("👨‍👩‍👧".repeat(40))).toEqual({ ok: false, code: "text_too_long" });
    expect(parseDisplayName("👨‍👩‍👧".repeat(3))).toMatchObject({ ok: true });
  });
});

describe("readDisplayName", () => {
  test("reads a stored name; a missing, bad or oversized one reads as unset", () => {
    expect(readDisplayName({ displayName: "Alice" })).toBe("Alice");
    for (const stored of [null, "x", [], {}, { displayName: 7 }, { displayName: "" }, { displayName: "‮ecilA" }]) {
      expect(readDisplayName(stored)).toBeUndefined();
    }
    expect(readDisplayName({ displayName: "a".repeat(65) })).toBeUndefined();
  });
});

describe("withDisplayName", () => {
  test("a first profile is the name and createdAt", () => {
    expect(withDisplayName("Alice", null, NOW)).toEqual({
      ok: true,
      record: { $type: "sh.unset.actor.profile", displayName: "Alice", createdAt: NOW },
    });
  });

  test("an update keeps createdAt and every other field, including ones this version does not know", () => {
    const existing = {
      $type: "sh.unset.actor.profile" as const,
      displayName: "Old",
      description: "Designer\nand writer",
      listed: true,
      avatar: {
        $type: "blob",
        ref: { $link: "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy" },
        mimeType: "image/png",
        size: 10,
      },
      pronouns: "they/them",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    expect(withDisplayName("New", existing, NOW)).toEqual({ ok: true, record: { ...existing, displayName: "New" } });
  });

  test("an empty name removes the field", () => {
    const existing = { $type: "sh.unset.actor.profile", displayName: "Old", createdAt: "2026-10-01T00:00:00.000Z" };
    expect(withDisplayName("", existing, NOW)).toEqual({
      ok: true,
      record: { $type: "sh.unset.actor.profile", createdAt: "2026-10-01T00:00:00.000Z" },
    });
  });

  test("a stored record another client broke keeps its other fields as they are; only the edit is judged", () => {
    for (const broken of [
      { description: 7 },
      { description: "x".repeat(257) },
      { description: "a\u0000b" },
      { avatar: "x" },
      { avatar: { $type: "blob", ref: { $link: "not-a-cid" }, mimeType: "image/png", size: 10 } },
      {
        avatar: {
          $type: "blob",
          ref: { $link: "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy" },
          mimeType: "image/svg+xml",
          size: 10,
        },
      },
      { createdAt: "yesterday" },
    ]) {
      expect(withDisplayName("Alice", broken, NOW)).toEqual({
        ok: true,
        record: { createdAt: NOW, ...broken, displayName: "Alice", $type: "sh.unset.actor.profile" },
      });
    }
  });
});

describe("the description", () => {
  test("keeps its line breaks and tabs, trims its ends, and refuses other controls", () => {
    expect(parseField("description", "  Designer\n\tand writer \n")).toEqual({
      ok: true,
      value: "Designer\n\tand writer",
    });
    for (const raw of ["a\u0000b", "a\u0007b", "\ud800", 7]) {
      expect(parseField("description", raw)).toEqual({ ok: false, code: "text_invalid" });
    }
  });

  test("is limited to the lexicon's 256 graphemes", () => {
    expect(parseField("description", "a".repeat(256))).toMatchObject({ ok: true });
    expect(parseField("description", "a".repeat(257))).toEqual({ ok: false, code: "text_too_long" });
  });

  test("a stored description with a bidirectional control still reads, as a name would not", () => {
    expect(readField("description", { description: "Ali‮ce" })).toBe("Ali‮ce");
    expect(readField("displayName", { displayName: "Ali‮ce" })).toBeUndefined();
  });
});

describe("an edit", () => {
  test("a reserved display name is refused, unless the account is official", () => {
    expect(parseEdit({ displayName: "Unset Support" })).toEqual({
      ok: false,
      field: "displayName",
      code: "name_reserved",
    });
    expect(parseEdit({ displayName: "Unset Support" }, true)).toEqual({
      ok: true,
      edit: { displayName: "Unset Support" },
    });
    expect(parseEdit({ description: "Ask unset support" })).toEqual({
      ok: true,
      edit: { description: "Ask unset support" },
    });
  });

  test("names the first refused field, and leaves out the fields it does not name", () => {
    expect(parseEdit({ description: "Hi" })).toEqual({ ok: true, edit: { description: "Hi" } });
    expect(parseEdit({ displayName: "a\nb", description: "a\u0000" })).toEqual({
      ok: false,
      field: "displayName",
      code: "text_invalid",
    });
    expect(parseEdit({ displayName: "Ada", description: "a".repeat(257) })).toEqual({
      ok: false,
      field: "description",
      code: "text_too_long",
    });
  });

  test("sets both fields at once, and an empty one removes only that field", () => {
    const existing = {
      $type: "sh.unset.actor.profile",
      displayName: "Old",
      description: "Old bio",
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    expect(withEdit({ displayName: "New", description: "" }, existing, NOW)).toEqual({
      ok: true,
      record: { $type: "sh.unset.actor.profile", displayName: "New", createdAt: "2026-10-01T00:00:00.000Z" },
    });
  });
});

describe("the chosen avatar", () => {
  const blob = (link: string, mimeType: string) => ({
    $type: "blob" as const,
    ref: { $link: link },
    mimeType,
    size: 10,
  });
  const circle = blob("bafkreicircle", "image/png");
  const generatedAvatar = {
    scheme: "ascii-framed-v1",
    circleDark: circle,
    circleLight: circle,
    squareDark: circle,
    squareLight: circle,
  };
  const record = { $type: "sh.unset.actor.profile" as const, createdAt: NOW, generatedAvatar, avatar: circle };

  test("the generated dark circle in avatar is no chosen picture", () => {
    expect(chosenAvatar(record)).toBeUndefined();
  });

  test("a WebP the member chose is named, and going back restores the generated circle", () => {
    const chosen = withAvatar(record, blob("bafkreichosen", "image/webp"));
    expect(chosenAvatar(chosen)).toBe("bafkreichosen");
    expect(chosen.generatedAvatar).toEqual(generatedAvatar);
    const back = withAvatar(chosen, null);
    expect(back.avatar).toEqual(circle);
    expect(chosenAvatar(back)).toBeUndefined();
  });

  test("another client's PNG or JPEG avatar is chosen, a GIF is not, and no generated avatar means none after going back", () => {
    expect(chosenAvatar({ avatar: blob("bafkreijpeg", "image/jpeg") })).toBe("bafkreijpeg");
    expect(chosenAvatar({ avatar: blob("bafkreipng", "image/png") })).toBe("bafkreipng");
    expect(chosenAvatar({ avatar: blob("bafkreigif", "image/gif") })).toBeUndefined();
    const { generatedAvatar: _g, ...plain } = record;
    expect(withAvatar({ ...plain, avatar: blob("bafkreichosen", "image/webp") }, null).avatar).toBeUndefined();
  });
});
