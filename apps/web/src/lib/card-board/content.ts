// What the editor may change inside a card of a kind with items, and the checks it makes before a save sends it. A
// save sends a card's content whole, in the shape the owner's read gives it without `surface` (apps/api src/domains/
// profile/save-content.ts `CardContent`). The API answers a show or icon value it does not know, or a string longer
// than its schema allows, by refusing the whole save (422, apps/api src/modules/page/model.ts and src/modules/profile/
// model.ts `linksFields`, `contactFields`), so the editor offers only known values and holds each field within the lexicon's limits
// (packages/lexicons/lexicons/sh/unset/card/links.json, contact.json): graphemes, which a member counts, and UTF-8 bytes, which the
// lexicon's maxLength counts and which are never fewer than the UTF-16 code units the API's schema counts.

import { graphemeCount } from "#lib/profile-limits.ts";
import type { CardOf, ContactButton, LinkIconName, LinkItem, OwnedBody } from "./cards.ts";

/** A links card's content: what a save sends for it. */
export type LinksContent = Omit<CardOf<"links">, "surface" | "layout">;

/** A contact card's content: what a save sends for it. */
export type ContactContent = Omit<CardOf<"contact">, "surface" | "layout">;

/** The content of a card whose items the editor changes. */
export type ItemContent = LinksContent | ContactContent;

/** A limit on a text field: at most `bytes` UTF-8 bytes and, when given, `graphemes` user-perceived characters. */
export type TextLimit = { readonly bytes: number; readonly graphemes?: number };

/** The lexicon's limits for a links card. */
export const LINKS_LIMITS = {
  items: 20,
  title: { graphemes: 100, bytes: 1000 },
  uri: { bytes: 2000 },
  label: { graphemes: 100, bytes: 1000 },
  description: { graphemes: 200, bytes: 2000 },
} as const satisfies Record<string, number | TextLimit>;

/** The lexicon's limits for a contact card. */
export const CONTACT_LIMITS = {
  buttons: 5,
  heading: { graphemes: 120, bytes: 1200 },
  text: { graphemes: 400, bytes: 4000 },
  uri: { bytes: 2000 },
  address: { bytes: 254 },
  label: { graphemes: 40, bytes: 400 },
} as const satisfies Record<string, number | TextLimit>;

/** The presets a contact link may take (contact.json `knownValues`), each with its own words and icon. */
export const CONTACT_PRESETS = ["book-call", "hire", "subscribe"] as const;

/** The icon names the lexicon knows (links.json `knownValues`), in the order the editor offers them. */
export const LINK_ICON_NAMES = [
  "website",
  "link",
  "email",
  "bluesky",
  "github",
  "tangled",
  "leaflet",
  "mastodon",
  "matrix",
] as const satisfies readonly LinkIconName[];

/** How a links card can show its links (links.json `show`). */
export const LINKS_SHOWS = ["list", "icons"] as const;

const utf8 = new TextEncoder();

/** Whether `text` is within `limit`. */
export function withinLimit(text: string, limit: TextLimit): boolean {
  if (utf8.encode(text).length > limit.bytes) return false;
  return limit.graphemes === undefined || graphemeCount(text) <= limit.graphemes;
}

/** The content of `body` when the editor changes its items, or null for a card of another kind. */
export function contentOf(body: OwnedBody): ItemContent | null {
  if (body.kind !== "links" && body.kind !== "contact") return null;
  const { surface: _surface, ...content } = body;
  return content;
}

/**
 * Whether two contents hold the same. Content keeps the key order the owner's read gives it (apps/api src/domains/
 * profile/card-kinds.ts: a card's kind, title or heading and text, show, then its list; a link's uri, label,
 * description, icon; a button's type, address or uri, preset, label), which contentOf keeps and every builder here
 * follows, so their JSON compares them.
 */
export const sameContent = (a: ItemContent | null, b: ItemContent | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** A links card's content shown as `show`, with its keys in the read's order. */
export const withShow = (content: LinksContent, show: (typeof LINKS_SHOWS)[number]): LinksContent => ({
  kind: "links",
  ...(content.title === undefined ? {} : { title: content.title }),
  show,
  items: content.items,
});

/** `list` with the entry at `from` moved to `to`, or null when either is outside it or they are the same. */
export function movedItem<T>(list: readonly T[], from: number, to: number): T[] | null {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return null;
  const next = [...list];
  const [entry] = next.splice(from, 1) as [T];
  next.splice(to, 0, entry);
  return next;
}

/** `list` without the entry at `at`. */
export const withoutItem = <T>(list: readonly T[], at: number): T[] => list.filter((_, index) => index !== at);

/** `list` with `entry` at `at`, in place of the one there, or after the last when `at` is the list's length. */
export const withItem = <T>(list: readonly T[], at: number, entry: T): T[] =>
  at >= list.length ? [...list, entry] : list.map((each, index) => (index === at ? entry : each));

/**
 * The item a refusal's `field` names inside the content ("items/3/uri": item 3, its `uri`), or undefined when it names
 * a field of the card itself (apps/api src/domains/profile/save-content.ts `CONTENT_FIELD`).
 */
export function itemField(field: string | undefined): { index: number; key: string | undefined } | undefined {
  const found = field === undefined ? null : /^(?:items|buttons)\/([0-9]{1,2})(?:\/([a-z]+))?$/i.exec(field);
  if (found === null) return undefined;
  return { index: Number(found[1]), key: found[2] };
}

/** An address a reader opens as a link: http or https only (apps/api src/domains/profile/card-kinds.ts webAddress). */
export function isWebAddress(uri: string): boolean {
  const protocol = URL.parse(uri)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

/**
 * Whether `address` is one plain email address: one @, a dot in the domain, no white space and none of mailto's
 * separators (RFC 6068 §2), so a mailto link made of it cannot add a recipient, a header or a body. The API refuses
 * any other (apps/api src/domains/profile/save-content.ts PLAIN_ADDRESS), and a reader draws no link for one.
 */
export const isPlainAddress = (address: string): boolean =>
  /^[^\s@?#&%,;:/\\<>"]+@[^\s@?#&%,;:/\\<>"]+\.[^\s@?#&%,;:/\\<>".]+$/.test(address);

/** What a link's form holds while the member edits it. Automatic leaves the icon to the address. */
export type LinkFields = { uri: string; label: string; icon: LinkIconName | "automatic" };

export const linkFields = (item?: LinkItem): LinkFields => ({
  uri: item?.uri ?? "",
  label: item?.label ?? "",
  icon: item?.icon ?? "automatic",
});

/** What is wrong with each field of a link's form, by field; empty when the link can be saved. */
export function linkErrors(fields: LinkFields): { uri?: string; label?: string } {
  const uri = fields.uri.trim();
  const errors: { uri?: string; label?: string } = {};
  if (uri === "") errors.uri = "Enter the address the link opens.";
  else if (!isWebAddress(uri)) errors.uri = "Use an address that starts with https:// or http://.";
  else if (!withinLimit(uri, LINKS_LIMITS.uri)) errors.uri = "That address is too long.";
  if (!withinLimit(fields.label.trim(), LINKS_LIMITS.label)) {
    errors.label = `Use at most ${LINKS_LIMITS.label.graphemes} characters.`;
  }
  return errors;
}

/**
 * The link the form makes, keeping what it does not show of the link it edits (its description). An empty label is
 * none, and the link says its address's host.
 */
export function linkOf(fields: LinkFields, was?: LinkItem): LinkItem {
  const label = fields.label.trim();
  return {
    uri: fields.uri.trim(),
    ...(label === "" ? {} : { label }),
    ...(was?.description === undefined ? {} : { description: was.description }),
    ...(fields.icon === "automatic" ? {} : { icon: fields.icon }),
  };
}

/**
 * What a contact button's form holds while the member edits it: its type, the address of each type (so switching
 * type keeps what was typed), its label and, for a link, its preset or none.
 */
export type ButtonFields = {
  type: ContactButton["type"];
  uri: string;
  address: string;
  label: string;
  preset: (typeof CONTACT_PRESETS)[number] | "none";
};

export const buttonFields = (button?: ContactButton): ButtonFields => ({
  type: button?.type ?? "link",
  uri: button?.type === "link" ? button.uri : "",
  address: button?.type === "email" ? button.address : "",
  label: button?.label ?? "",
  preset: button?.type === "link" ? (button.preset ?? "none") : "none",
});

/** What is wrong with each field of a contact button's form, by field; empty when the button can be saved. */
export function buttonErrors(fields: ButtonFields): { uri?: string; address?: string; label?: string } {
  const errors: { uri?: string; address?: string; label?: string } = {};
  if (fields.type === "link") {
    const uri = fields.uri.trim();
    if (uri === "") errors.uri = "Enter the address the button opens.";
    else if (!isWebAddress(uri)) errors.uri = "Use an address that starts with https:// or http://.";
    else if (!withinLimit(uri, CONTACT_LIMITS.uri)) errors.uri = "That address is too long.";
  } else {
    const address = fields.address.trim();
    if (address === "") errors.address = "Enter the email address the button writes to.";
    else if (!withinLimit(address, CONTACT_LIMITS.address) || !isPlainAddress(address)) {
      errors.address = "Use one email address, like name@example.com.";
    }
  }
  if (!withinLimit(fields.label.trim(), CONTACT_LIMITS.label)) {
    errors.label = `Use at most ${CONTACT_LIMITS.label.graphemes} characters.`;
  }
  return errors;
}

/** The button the form makes. An empty label is none: the button says its preset's words, or its address. */
export function buttonOf(fields: ButtonFields): ContactButton {
  const label = fields.label.trim();
  const labelled = label === "" ? {} : { label };
  if (fields.type === "email") return { type: "email", address: fields.address.trim(), ...labelled };
  return {
    type: "link",
    uri: fields.uri.trim(),
    ...(fields.preset === "none" ? {} : { preset: fields.preset }),
    ...labelled,
  };
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` has only the `allowed` keys. */
const onlyKeys = (value: Json, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key));

/** Whether `value` is absent, or a string of at most `units` UTF-16 code units (and at least `least`). */
const optionalString = (value: unknown, units: number, least = 0): boolean =>
  value === undefined || (typeof value === "string" && value.length >= least && value.length <= units);

const known = <T extends string>(values: readonly T[], value: unknown): boolean =>
  value === undefined || values.some((each) => each === value);

function linkItemOf(value: unknown): LinkItem | null {
  if (!isObject(value) || !onlyKeys(value, ["uri", "label", "description", "icon"])) return null;
  const { uri, label, description, icon } = value;
  if (typeof uri !== "string" || !optionalString(uri, LINKS_LIMITS.uri.bytes, 1) || !isWebAddress(uri)) return null;
  if (!optionalString(label, LINKS_LIMITS.label.bytes) || !optionalString(description, LINKS_LIMITS.description.bytes))
    return null;
  if (!known(LINK_ICON_NAMES, icon)) return null;
  return value as LinkItem;
}

function buttonOfJson(value: unknown): ContactButton | null {
  if (!isObject(value)) return null;
  const { type, uri, address, preset, label } = value;
  if (!optionalString(label, CONTACT_LIMITS.label.bytes)) return null;
  if (type === "link") {
    if (!onlyKeys(value, ["type", "uri", "preset", "label"]) || typeof uri !== "string") return null;
    return optionalString(uri, CONTACT_LIMITS.uri.bytes, 1) && isWebAddress(uri) && known(CONTACT_PRESETS, preset)
      ? (value as ContactButton)
      : null;
  }
  if (type !== "email" || !onlyKeys(value, ["type", "address", "label"]) || typeof address !== "string") return null;
  return optionalString(address, CONTACT_LIMITS.address.bytes) && isPlainAddress(address)
    ? (value as ContactButton)
    : null;
}

function contactOfJson(value: Json): ContactContent | null {
  if (!onlyKeys(value, ["kind", "heading", "text", "buttons"])) return null;
  const { heading, text, buttons } = value;
  if (!optionalString(heading, CONTACT_LIMITS.heading.bytes) || !optionalString(text, CONTACT_LIMITS.text.bytes))
    return null;
  if (!Array.isArray(buttons) || buttons.length > CONTACT_LIMITS.buttons) return null;
  return buttons.every((button) => buttonOfJson(button) !== null) ? (value as ContactContent) : null;
}

/**
 * A card's content as the save form carries it (JSON), or null when it is not one the API would take as a whole (an
 * unknown key, kind, show, icon, button type or preset value, a field of the wrong type, a list over its limit, or a
 * string over the API schema's length) or not one the editor makes: an address that is not http or https, or an email
 * that is not one plain address, which the action refuses before the API is called. Grapheme and byte limits the API
 * answers card by card.
 */
export function parseContent(json: string): ItemContent | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  if (value.kind === "contact") return contactOfJson(value);
  if (value.kind !== "links" || !onlyKeys(value, ["kind", "title", "show", "items"])) return null;
  const { title, show, items } = value;
  if (!optionalString(title, LINKS_LIMITS.title.bytes) || !known(LINKS_SHOWS, show)) return null;
  if (!Array.isArray(items) || items.length > LINKS_LIMITS.items) return null;
  if (!items.every((item) => linkItemOf(item) !== null)) return null;
  return value as LinksContent;
}
