// The one place input is read. Everything past this point works on parsed values and never on what the app sent.

import { LIMITS } from "./limits.ts";
import { type CheckedPicture, checkPicture } from "./picture.ts";
import { type CleanText, clean } from "./text.ts";
import type { AvatarGlyph, FailureReason, RenderFailure, Theme } from "./types.ts";

export type ParsedPerson = { name: CleanText; handle: CleanText; picture?: CheckedPicture };
export type ParsedProfile = {
  kind: "profile";
  person: ParsedPerson;
  bio?: CleanText;
  eyebrow?: CleanText;
  lang?: string;
};
export type ParsedPost = { kind: "post"; author: ParsedPerson; text: CleanText; lang?: string };
export type ParsedArticle = {
  kind: "article";
  authorName: CleanText;
  title: CleanText;
  excerpt?: CleanText;
  label?: CleanText;
  lang?: string;
};
export type ParsedPreview = ParsedProfile | ParsedPost | ParsedArticle;
export type Parsed = { ok: true; preview: ParsedPreview; theme?: Theme };

export type AvatarInk = 1 | 2 | 3 | 4 | 5;
export type ParsedAvatar = { ink: AvatarInk; shape: "circle" | "square"; glyphs: AvatarGlyph[] };
export type ParsedAvatarInput = { ok: true; avatar: ParsedAvatar; theme?: Theme };

type Fields = Record<string, unknown>;

/** Raised and caught inside this file only; `parseInput` turns it into a result. */
class Refusal extends Error {
  readonly reason: FailureReason;
  readonly field: string;
  constructor(reason: FailureReason, field: string) {
    super(reason);
    this.reason = reason;
    this.field = field;
  }
}

function fields(value: unknown, field: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Refusal("invalid-input", field);
  return value as Fields;
}

function optionalText(source: Fields, key: string, field: string, limit: number): CleanText | undefined {
  const value = source[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Refusal("invalid-input", field);
  if (value.length > limit) throw new Refusal("input-too-large", field);
  const text = clean(value);
  return text === "" ? undefined : text;
}

function requiredText(source: Fields, key: string, field: string, limit: number): CleanText {
  const text = optionalText(source, key, field, limit);
  if (text === undefined) throw new Refusal("invalid-input", field);
  return text;
}

function optionalPicture(source: Fields, field: string): CheckedPicture | undefined {
  if (source.picture === undefined) return undefined;
  const picture = checkPicture(source.picture);
  if (typeof picture === "string") throw new Refusal(picture, field);
  return picture;
}

function optionalLang(source: Fields): string | undefined {
  const lang = source.lang;
  if (lang === undefined) return undefined;
  if (typeof lang !== "string") throw new Refusal("invalid-input", "lang");
  if (lang.length > LIMITS.lang) throw new Refusal("input-too-large", "lang");
  try {
    // Native validation covers Unicode BCP 47 locale identifiers, not every legacy BCP 47 tag.
    // https://tc39.es/ecma402/#sec-language-tags — retain the caller's spelling after validation.
    Intl.getCanonicalLocales(lang);
  } catch (error) {
    if (error instanceof RangeError) throw new Refusal("invalid-input", "lang");
    throw error;
  }
  return lang;
}

function person(source: Fields, prefix: string): ParsedPerson {
  const name = requiredText(source, "name", `${prefix}name`, LIMITS.text.name);
  const handle = requiredText(source, "handle", `${prefix}handle`, LIMITS.text.handle);
  // The template adds the at sign. A handle that brings its own would be drawn with two.
  if (handle.startsWith("@")) throw new Refusal("invalid-input", `${prefix}handle`);
  const picture = optionalPicture(source, `${prefix}picture`);
  return { name, handle, ...(picture && { picture }) };
}

function profile(source: Fields): ParsedProfile {
  const bio = optionalText(source, "bio", "bio", LIMITS.text.bio);
  const eyebrow = optionalText(source, "eyebrow", "eyebrow", LIMITS.text.eyebrow);
  const lang = optionalLang(source);
  return {
    kind: "profile",
    person: person(source, ""),
    ...(bio && { bio }),
    ...(eyebrow && { eyebrow }),
    ...(lang && { lang }),
  };
}

function post(source: Fields): ParsedPost {
  const lang = optionalLang(source);
  return {
    kind: "post",
    author: person(fields(source.author, "author"), "author."),
    text: requiredText(source, "text", "text", LIMITS.text.postText),
    ...(lang && { lang }),
  };
}

function article(source: Fields): ParsedArticle {
  const excerpt = optionalText(source, "excerpt", "excerpt", LIMITS.text.excerpt);
  const label = optionalText(source, "label", "label", LIMITS.text.label);
  const lang = optionalLang(source);
  return {
    kind: "article",
    authorName: requiredText(fields(source.author, "author"), "name", "author.name", LIMITS.text.name),
    title: requiredText(source, "title", "title", LIMITS.text.title),
    ...(excerpt && { excerpt }),
    ...(label && { label }),
    ...(lang && { lang }),
  };
}

function preview(source: Fields): ParsedPreview {
  switch (source.kind) {
    case "profile":
      return profile(source);
    case "post":
      return post(source);
    case "article":
      return article(source);
    default:
      throw new Refusal("invalid-input", "kind");
  }
}

function theme(options: unknown): Theme | undefined {
  if (options === undefined) return undefined;
  const value = fields(options, "options").theme;
  if (value === undefined || value === "dark" || value === "light") return value;
  throw new Refusal("invalid-input", "options.theme");
}

const AVATAR_CHARACTERS: ReadonlySet<string> = new Set(LIMITS.avatar.characters);
const GLYPH_PARTS: ReadonlySet<unknown> = new Set(["ink", "frame", "accent"]);

/** A finite number from `low` to `high`. */
function number(source: Fields, key: string, field: string, low: number, high: number): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < low || value > high) {
    throw new Refusal("invalid-input", field);
  }
  return value;
}

function glyph(value: unknown, field: string): AvatarGlyph {
  const source = fields(value, field);
  const { ch, part } = source;
  if (typeof ch !== "string" || !AVATAR_CHARACTERS.has(ch)) throw new Refusal("invalid-input", `${field}.ch`);
  if (!GLYPH_PARTS.has(part)) throw new Refusal("invalid-input", `${field}.part`);
  const size = number(source, "size", `${field}.size`, 0, LIMITS.avatar.glyphSize);
  if (size === 0) throw new Refusal("invalid-input", `${field}.size`);
  const placed = {
    x: number(source, "x", `${field}.x`, 0, 100),
    y: number(source, "y", `${field}.y`, 0, 100),
    ch,
    part: part as AvatarGlyph["part"],
    size,
  };
  if (source.rotate === undefined) return placed;
  const rotate = number(source, "rotate", `${field}.rotate`, 0, 360);
  if (rotate === 360) throw new Refusal("invalid-input", `${field}.rotate`);
  return { ...placed, rotate };
}

function avatar(source: Fields): ParsedAvatar {
  const { ink, shape, glyphs } = source;
  if (ink !== 1 && ink !== 2 && ink !== 3 && ink !== 4 && ink !== 5) throw new Refusal("invalid-input", "ink");
  if (shape !== "circle" && shape !== "square") throw new Refusal("invalid-input", "shape");
  if (!Array.isArray(glyphs) || glyphs.length === 0) throw new Refusal("invalid-input", "glyphs");
  if (glyphs.length > LIMITS.avatar.glyphs) throw new Refusal("input-too-large", "glyphs");
  // Read by index, so a hole in the array is refused like any other missing glyph.
  const parsed = Array.from({ length: glyphs.length }, (_, index) => glyph(glyphs[index], `glyphs[${index}]`));
  return { ink, shape, glyphs: parsed };
}

export function parseAvatarInput(input: unknown, options: unknown): ParsedAvatarInput | RenderFailure {
  try {
    const chosen = theme(options);
    return { ok: true, avatar: avatar(fields(input, "input")), ...(chosen && { theme: chosen }) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.reason, field: error.field };
    throw error;
  }
}

export function parseInput(input: unknown, options: unknown): Parsed | RenderFailure {
  try {
    const chosen = theme(options);
    return { ok: true, preview: preview(fields(input, "input")), ...(chosen && { theme: chosen }) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.reason, field: error.field };
    throw error;
  }
}
