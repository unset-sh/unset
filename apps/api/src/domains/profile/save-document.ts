// The next sh.unset.card record for a markdown document whose text or surface changed. Images already listed stay. A
// picture destination that is not one of those links is refused, including a browser blob: URL and an http(s) address.
import { fromJson, sh } from "@unset-sh/lexicons";
import { parseDocument } from "../image/document.ts";
import { CARD_COLLECTION, DOCUMENT_TYPE } from "./public-page.ts";

const card = sh.unset.card;

export type SaveDocumentCode = "document_invalid" | "image_address" | "image_repeat" | "document_empty";

/** The string literals of a lexicon string type, without its open `UnknownString` member. */
type KnownValues<T> = T extends string ? (string extends T ? never : T) : never;

/**
 * The surfaces sh.unset.card `surface` knows. The generated code carries the lexicon's knownValues only as a type,
 * so this list is checked against it: a value the lexicon does not know fails to compile. Absent, or a value not
 * here, is drawn filled.
 */
export const SURFACES = ["filled", "outlined", "plain"] as const satisfies readonly KnownValues<
  sh.unset.card.Main["surface"]
>[];
export type Surface = (typeof SURFACES)[number];

/** The stored card's surface when it is one this version knows. */
export function surfaceOf(value: unknown): Surface | undefined {
  const surface = objectOf(value)?.surface;
  return SURFACES.find((known) => known === surface);
}

/** `surface` absent keeps the stored one, a value this version may not know included. */
export function saveDocument(
  existing: unknown,
  text: string,
  surface?: Surface,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly code: SaveDocumentCode } {
  if (text.trim() === "") return { ok: false, code: "document_empty" };
  const stored = objectOf(existing);
  const styled = surface === undefined ? {} : { surface };
  const content = stored === undefined ? undefined : objectOf(stored.content);
  if (stored === undefined || content === undefined || content.$type !== DOCUMENT_TYPE) {
    return { ok: false, code: "document_invalid" };
  }
  let parsed: ReturnType<typeof card.$safeParse>;
  try {
    parsed = card.$safeParse(fromJson({ ...stored, $type: CARD_COLLECTION, content: { ...content, text }, ...styled }));
  } catch {
    return { ok: false, code: "document_invalid" };
  }
  if (!parsed.success || parsed.value.content.$type !== DOCUMENT_TYPE) return { ok: false, code: "document_invalid" };
  const document = parseDocument(parsed.value.content);
  if (!document.ok) return { ok: false, code: document.code };
  return { ok: true, record: { ...stored, content: { ...content, text }, ...styled } };
}

/** A new markdown card, with no surface (filled) unless one is chosen. The page lists the card and lays it out. */
export function createDocument(
  text: string,
  now: string,
  surface?: Surface,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly code: SaveDocumentCode } {
  if (text.trim() === "") return { ok: false, code: "document_empty" };
  const record = {
    $type: CARD_COLLECTION,
    content: { $type: DOCUMENT_TYPE, text },
    ...(surface === undefined ? {} : { surface }),
    createdAt: now,
  };
  let parsed: ReturnType<typeof card.$safeParse>;
  try {
    parsed = card.$safeParse(fromJson(record));
  } catch {
    return { ok: false, code: "document_invalid" };
  }
  if (!parsed.success || parsed.value.content.$type !== DOCUMENT_TYPE) return { ok: false, code: "document_invalid" };
  const document = parseDocument(parsed.value.content);
  if (!document.ok) return { ok: false, code: document.code };
  return { ok: true, record };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
