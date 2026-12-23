// The next sh.unset.card record for a markdown document whose text or surface changed. A picture destination that is
// not a listed image link, a browser blob: URL or an http(s) address included, is refused.
import { fromJson, sh } from "@unset-sh/lexicons";
import { parseDocument } from "../../shared/records/document.ts";
import { withoutInvisible } from "../../shared/records/member-text.ts";
import { SURFACES, type Surface } from "../../shared/records/card-kinds.ts";
import { CARD_COLLECTION, DOCUMENT_TYPE } from "./public-page.ts";

const card = sh.unset.card;

export type SaveDocumentCode = "document_invalid" | "image_address" | "image_repeat" | "document_empty";

/** The stored card's surface when it is one this version knows. */
export function surfaceOf(value: unknown): Surface | undefined {
  const surface = objectOf(value)?.surface;
  return SURFACES.find((known) => known === surface);
}

/** `surface` absent keeps the stored one, a value this version may not know included. */
export function saveDocument(
  existing: unknown,
  words: string,
  surface?: Surface,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly code: SaveDocumentCode } {
  const text = withoutInvisible(words);
  if (text.trim() === "") return { ok: false, code: "document_empty" };
  const stored = objectOf(existing);
  const styled = surface === undefined ? {} : { surface };
  const content = stored === undefined ? undefined : objectOf(stored.content);
  if (stored === undefined || content === undefined || content.$type !== DOCUMENT_TYPE) {
    return { ok: false, code: "document_invalid" };
  }
  let parsed: ReturnType<typeof card.$safeParse>;
  try {
    // Only what the edit writes is judged: the content with its new text and the surface; other stored fields are kept.
    parsed = card.$safeParse(fromJson({ $type: CARD_COLLECTION, content: { ...content, text }, ...styled }));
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
  words: string,
  now: string,
  surface?: Surface,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly code: SaveDocumentCode } {
  const text = withoutInvisible(words);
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
