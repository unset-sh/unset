// The next sh.unset.card record for a markdown document whose text changed. Images already listed stay. A picture
// destination that is not one of those links is refused, including a browser blob: URL and an http(s) address.
import { fromJson, sh } from "@unset-sh/lexicons";
import { parseDocument } from "../image/document.ts";
import { CARD_COLLECTION, DOCUMENT_TYPE } from "./public-page.ts";

const card = sh.unset.card;

export type SaveDocumentCode = "document_invalid" | "image_address" | "image_repeat" | "document_empty";

export function saveDocument(
  existing: unknown,
  text: string,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly code: SaveDocumentCode } {
  if (text.trim() === "") return { ok: false, code: "document_empty" };
  const stored = objectOf(existing);
  const content = stored === undefined ? undefined : objectOf(stored.content);
  if (stored === undefined || content === undefined || content.$type !== DOCUMENT_TYPE) {
    return { ok: false, code: "document_invalid" };
  }
  let parsed: ReturnType<typeof card.$safeParse>;
  try {
    parsed = card.$safeParse(fromJson({ ...stored, $type: CARD_COLLECTION, content: { ...content, text } }));
  } catch {
    return { ok: false, code: "document_invalid" };
  }
  if (!parsed.success || parsed.value.content.$type !== DOCUMENT_TYPE) return { ok: false, code: "document_invalid" };
  const document = parseDocument(parsed.value.content);
  if (!document.ok) return { ok: false, code: document.code };
  return { ok: true, record: { ...stored, content: { ...content, text } } };
}

/** A new markdown card. Surface stays absent (filled); the page lists the card and lays it out, it does not style it. */
export function createDocument(
  text: string,
  now: string,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly code: SaveDocumentCode } {
  if (text.trim() === "") return { ok: false, code: "document_empty" };
  const record = { $type: CARD_COLLECTION, content: { $type: DOCUMENT_TYPE, text }, createdAt: now };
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
