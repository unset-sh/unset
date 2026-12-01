// The next sh.unset.card record for a links or contact card whose content the owner's editor sent, in the shape the
// owner's read gives it (card-kinds.ts `ownerCardBody`, without `surface`, which a restyle changes). The body replaces
// the content's fields it names; every other field of the stored record (surface, createdAt) and of its content is
// kept. The whole record is then validated with the lexicon's generated code, and its first issue names the refused
// field. Two rules the lexicon leaves to readers are checked here first, since a reader would drop what they refuse:
// a link that is not http or https, and an email that is not one plain address.
import { isDeepStrictEqual } from "node:util";
import { fromJson, sh } from "@unset-sh/lexicons";
import { type CardBody, webAddress } from "./card-kinds.ts";
import { CARD_COLLECTION } from "./public-page.ts";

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
  "^(?:title|show|items|heading|text|buttons|items/[0-9]{1,2}/(?:uri|label|description|icon)|buttons/[0-9]/(?:uri|preset|label|address))$";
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

/** The content's lexicon fields, each only when present; a field the body leaves out is removed. */
function lexiconContent(content: CardContent): { readonly $type: string; readonly fields: Record<string, unknown> } {
  const present = (fields: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  if (content.kind === "links") {
    return {
      $type: links.$type,
      fields: present({
        title: content.title,
        show: content.show,
        items: content.items.map((item) =>
          present({ uri: item.uri, label: item.label, description: item.description, icon: item.icon }),
        ),
      }),
    };
  }
  return {
    $type: contact.$type,
    fields: present({
      heading: content.heading,
      text: content.text,
      buttons: content.buttons.map((button) =>
        button.type === "link"
          ? present({ $type: contact.link.$type, uri: button.uri, preset: button.preset, label: button.label })
          : present({ $type: contact.email.$type, address: button.address, label: button.label }),
      ),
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

/**
 * The stored card with `content` written in, or the first refusal. `changed` is false when the content is the stored
 * one, so the save writes nothing.
 */
export function saveContent(
  stored: unknown,
  content: CardContent,
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>>; readonly changed: boolean }
  | ContentRefusal {
  const record = objectOf(stored);
  const storedContent = objectOf(record?.content);
  const { $type, fields } = lexiconContent(content);
  if (record === undefined || storedContent === undefined || storedContent.$type !== $type) {
    return refusal("kind_mismatch");
  }
  const early = readerRefusal(content);
  if (early !== undefined) return early;
  const kept = Object.fromEntries(
    Object.entries(storedContent).filter(([key]) => !(OWNED[content.kind] as readonly string[]).includes(key)),
  );
  const next = { ...kept, $type, ...fields };
  let parsed: ReturnType<typeof card.$safeParse>;
  try {
    parsed = card.$safeParse(fromJson({ ...record, $type: CARD_COLLECTION, content: next }));
  } catch {
    return refusal("content_invalid");
  }
  if (!parsed.success) {
    const issue = parsed.reason.issues[0];
    if (issue === undefined) return refusal("content_invalid");
    const field = fieldOf(issue.path);
    if (issue.code !== "too_big") return refusal("content_invalid", field);
    return refusal(Array.isArray(issue.input) ? "list_too_long" : "text_too_long", field);
  }
  return { ok: true, record: { ...record, content: next }, changed: !isDeepStrictEqual(next, storedContent) };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
