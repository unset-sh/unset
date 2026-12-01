// The next sh.unset.card record for a links or contact card whose content the owner's editor sent, in the shape the
// owner's read gives it (card-kinds.ts `ownerCardBody`, without `surface`, which a restyle changes). The owner's save
// is the new value of every field the read shows: the title, show and items, or the heading, text and buttons, each
// item and button whole, so a show, icon or preset value this version does not know, and a field of an item or
// button it does not know, are replaced. A link whose address is not http or https, which the read drops and readers
// ignore, is dropped too. Kept as stored: the record's other fields (surface, createdAt), the content's other keys,
// and contact buttons of a kind this version does not know (another app's union member), after the written buttons
// in their stored order, counted toward the lexicon's limit. Content the editor sends back as it read it writes
// nothing. The whole record is then validated with the lexicon's generated code, and its first issue names the
// refused field. Two rules the lexicon leaves to readers are checked here first, since a reader would drop what they
// refuse: a link that is not http or https, and an email that is not one plain address.
import { isDeepStrictEqual } from "node:util";
import { fromJson, sh } from "@unset-sh/lexicons";
import { type CardBody, ownerCardBody, webAddress } from "./card-kinds.ts";
import { CARD_COLLECTION, parsedCard } from "./public-page.ts";

const card = sh.unset.card;
const links = sh.unset.card.links;
const contact = sh.unset.card.contact;

export type LinksContent = Omit<Extract<CardBody, { readonly kind: "links" }>, "surface">;
export type ContactContent = Omit<Extract<CardBody, { readonly kind: "contact" }>, "surface">;
/** A card's content as the owner's editor sends it, by kind. */
export type CardContent = LinksContent | ContactContent;

/**
 * `kind_mismatch`: the stored card is not of the content's kind (or breaks the lexicon). `uri_scheme`: a link that is
 * not http or https. `email_invalid`: an address that is not one plain address. `text_too_long` and `list_too_long`:
 * over a lexicon limit (graphemes or bytes, or items). `content_invalid`: anything else the lexicon refuses.
 */
export type SaveContentCode =
  "kind_mismatch" | "uri_scheme" | "email_invalid" | "text_too_long" | "list_too_long" | "content_invalid";

/**
 * The fields a refusal may name: a path inside `content`, with list positions counted from 0. The route's schema takes
 * this pattern, so a path outside it is never answered.
 */
export const CONTENT_FIELD =
  "^(?:title|show|items|heading|text|buttons" +
  "|items/[0-9]{1,2}/(?:uri|label|description|icon)|buttons/[0-9]/(?:uri|preset|label|address))$";
const contentField = new RegExp(CONTENT_FIELD);

export type ContentRefusal = { readonly ok: false; readonly code: SaveContentCode; readonly field?: string };

/**
 * One plain address, as web's reader requires before it builds a mailto link (apps/web/src/lib/components/profile/
 * cards/bodies.ts `mailtoHref`): one @, a dot in the domain, no white space and none of mailto's separators (RFC 6068
 * §2), so the link cannot add a recipient, a header or a body. Kept the same, so a saved address is always a link.
 */
const PLAIN_ADDRESS = /^[^\s@?#&%,;:/\\<>"]+@[^\s@?#&%,;:/\\<>"]+\.[^\s@?#&%,;:/\\<>".]+$/;

const refusal = (code: SaveContentCode, field?: string): ContentRefusal =>
  field === undefined ? { ok: false, code } : { ok: false, code, field };

/** The first field the lexicon would not read for the reader's rules: a link scheme, or an email address. */
function readerRefusal(content: CardContent): ContentRefusal | undefined {
  if (content.kind === "links") {
    const at = content.items.findIndex((item) => webAddress(item.uri) === undefined);
    return at === -1 ? undefined : refusal("uri_scheme", `items/${at}/uri`);
  }
  for (const [at, button] of content.buttons.entries()) {
    if (button.type === "link" && webAddress(button.uri) === undefined)
      return refusal("uri_scheme", `buttons/${at}/uri`);
    if (button.type === "email" && !PLAIN_ADDRESS.test(button.address)) {
      return refusal("email_invalid", `buttons/${at}/address`);
    }
  }
  return undefined;
}

/**
 * An object without its undefined fields, so a field the body leaves out is absent from the record. Not card-kinds.ts
 * `present`, which drops undefined entries from a list.
 */
const defined = (fields: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/**
 * The content's lexicon fields, each only when present, and `unknownButtons` after the written ones. The generated
 * `$build` helpers are not used: they only add `$type`, keep undefined fields, and type `uri` as a
 * `${string}:${string}` template a body string needs a cast for. The whole record is validated after this instead.
 */
function lexiconContent(
  content: CardContent,
  unknownButtons: readonly unknown[],
): { readonly $type: string; readonly fields: Record<string, unknown> } {
  if (content.kind === "links") {
    return {
      $type: links.$type,
      fields: defined({
        title: content.title,
        show: content.show,
        items: content.items.map((item) =>
          defined({ uri: item.uri, label: item.label, description: item.description, icon: item.icon }),
        ),
      }),
    };
  }
  return {
    $type: contact.$type,
    fields: defined({
      heading: content.heading,
      text: content.text,
      buttons: [
        ...content.buttons.map((button) =>
          button.type === "link"
            ? defined({ $type: contact.link.$type, uri: button.uri, preset: button.preset, label: button.label })
            : defined({ $type: contact.email.$type, address: button.address, label: button.label }),
        ),
        ...unknownButtons,
      ],
    }),
  };
}

/** The keys each kind's body owns in its content: the stored ones are replaced, absent ones removed. */
const OWNED = { links: ["title", "show", "items"], contact: ["heading", "text", "buttons"] } as const;

/** The issue's place inside `content` when it is a field a refusal may name. */
function fieldOf(path: readonly PropertyKey[]): string | undefined {
  if (path[0] !== "content") return undefined;
  const field = path.slice(1).map(String).join("/");
  return contentField.test(field) ? field : undefined;
}

/** The stored buttons of a kind this version does not know, in their order: the read leaves them out. */
function unknownButtonsOf(content: Record<string, unknown>): readonly unknown[] {
  const buttons = content.buttons;
  if (!Array.isArray(buttons)) return [];
  return buttons.filter((button) => !contact.email.$isTypeOf(button) && !contact.link.$isTypeOf(button));
}

/** The body the owner's editor read, without `surface`, which content does not carry. */
function readContent(stored: unknown): Readonly<Record<string, unknown>> | undefined {
  const record = parsedCard(stored);
  if (record === undefined) return undefined;
  const read: Record<string, unknown> = { ...ownerCardBody(record) };
  delete read.surface;
  return read;
}

/**
 * The stored card with `content` written in, or the first refusal. `changed` is false when the content is the body
 * the editor read, so the save writes nothing.
 */
export function saveContent(
  stored: unknown,
  content: CardContent,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>>; readonly changed: boolean }
  | ContentRefusal {
  const record = objectOf(stored);
  const storedContent = objectOf(record?.content);
  const read = readContent(stored);
  if (record === undefined || storedContent === undefined || read?.kind !== content.kind) {
    return refusal("kind_mismatch");
  }
  if (isDeepStrictEqual(content, read)) return { ok: true, record, changed: false };
  const { $type, fields } = lexiconContent(content, content.kind === "contact" ? unknownButtonsOf(storedContent) : []);
  const early = readerRefusal(content);
  if (early !== undefined) return early;
  const kept = Object.fromEntries(
    Object.entries(storedContent).filter(([key]) => !(OWNED[content.kind] as readonly string[]).includes(key)),
  );
  const next = { ...kept, $type, ...fields };
  const parsed = card.$safeParse(fromJson({ ...record, $type: CARD_COLLECTION, content: next }));
  if (!parsed.success) {
    const issue = parsed.reason.issues[0];
    if (issue === undefined) return refusal("content_invalid");
    const field = fieldOf(issue.path);
    if (issue.code !== "too_big") return refusal("content_invalid", field);
    return refusal(Array.isArray(issue.input) ? "list_too_long" : "text_too_long", field);
  }
  return { ok: true, record: { ...record, content: next }, changed: true };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
