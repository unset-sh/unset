// The next sh.unset.card record for a card whose content the owner's editor sent, in the shape the owner's read gives
// it (card-kinds.ts `ownerCardBody`, without `surface`, which a restyle changes): links, contact, code, skills,
// projects, article, embed or pictures. A markdown card keeps its text edit (./save-document.ts). The owner's save is the new
// value of every field the read shows, so a show, icon or preset value this version does not know is replaced. A
// field of an item, button or image this version does not know is kept from the stored entry with the same identity
// (a link's or button's address, a project's title, an image's record), so another app's nested metadata survives an
// edit; an entry the save removes or re-addresses loses it. A link, and a
// project item's address, that is not http or https, which the read drops and readers ignore, is dropped too. Kept as
// stored: the record's other fields (surface, createdAt), the content's other keys, and contact buttons of a kind this
// version does not know (another app's union member), after the written buttons in their stored order, counted toward
// the lexicon's limit. No image is added here: an image use must name a library image (uri and CID) already on the
// card, so pictures are reordered, removed or given another alt text or crop, and a project or article keeps or drops
// the image it has. A picture is listed once: a pictures card stored with the same picture twice refuses every change
// that keeps both (`image_repeat`) until the duplicate is removed. Content the editor sends back as it read it writes
// nothing. The whole record is then validated with the lexicon's generated code, and its first issue names the refused
// field. Rules the lexicon leaves to readers or to this app are checked first: a link that is not http or https, an
// email that is not one plain address, and a new image. A crop is checked against the lexicon only; one that does not
// fit the image's pixels is drawn as the full frame by readers.
import { isDeepStrictEqual } from "node:util";
import { fromJson, sh } from "@unset-sh/lexicons";
import type { ImageUse } from "../image/document.ts";
import { type CardBody, ownerCardBody, type UnknownCard, webAddress } from "./card-kinds.ts";
import { withoutInvisibleDeep } from "./member-text.ts";
import { CARD_COLLECTION, parsedCard } from "./public-page.ts";

const card = sh.unset.card;
const links = sh.unset.card.links;
const contact = sh.unset.card.contact;

/** A card's content as the owner's editor sends it, by kind: the read's body without `surface`, markdown aside. */
export type CardContent =
  Exclude<CardBody, { readonly kind: "text" }> extends infer B
    ? B extends unknown
      ? Omit<B, "surface">
      : never
    : never;

/**
 * `kind_mismatch`: the stored card is not of the content's kind (or breaks the lexicon). `uri_scheme`: a link that is
 * not http or https. `email_invalid`: an address that is not one plain address. `image_new`: an image use whose image
 * (uri and CID) is not already on the card. `image_repeat`: a picture listed twice. `text_too_long` and
 * `list_too_long`: over a lexicon limit (graphemes or bytes, or items). `content_invalid`: anything else the lexicon
 * refuses, such as a `publishedAt` that is not a datetime.
 */
export type SaveContentCode =
  | "kind_mismatch"
  | "uri_scheme"
  | "email_invalid"
  | "image_new"
  | "image_repeat"
  | "text_too_long"
  | "list_too_long"
  | "content_invalid";

/**
 * The fields a refusal may name: a path inside `content`, with list positions counted from 0. The route's schema takes
 * this pattern, so a path outside it is never answered.
 */
const IMAGE_USE = "(?:/(?:alt|crop(?:/(?:aspect|x|y|width|height))?))?";
export const CONTENT_FIELD =
  "^(?:title|show|heading|text|fileName|language|uri|description|publishedAt" +
  `|cover${IMAGE_USE}` +
  "|items(?:/[0-9]{1,2}(?:/(?:uri|label|description|icon|title|tag|image" +
  `${IMAGE_USE}))?)?` +
  "|buttons(?:/[0-9](?:/(?:uri|preset|label|address))?)?" +
  `|images(?:/[0-9]{1,3}${IMAGE_USE})?)$`;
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

/** An image's identity: its library record's uri and the CID the use pins. */
export const imageKey = (use: ImageUse) => `${use.image.uri} ${use.image.cid}`;

/** The images the editor read on the card: the only ones a save may name. */
function imagesOf(read: CardBody): ReadonlySet<string> {
  switch (read.kind) {
    case "pictures":
      return new Set(read.images.map(imageKey));
    case "projects":
      return new Set(read.items.flatMap((item) => (item.image === undefined ? [] : [imageKey(item.image)])));
    case "article":
      return new Set(read.cover === undefined ? [] : [imageKey(read.cover)]);
    default:
      return new Set();
  }
}

/**
 * The first field the lexicon would let through but readers or this app refuse: a link scheme, an email address, or
 * an image not already on the card.
 */
function readerRefusal(content: CardContent, onCard: ReadonlySet<string>): ContentRefusal | undefined {
  const isNew = (use: ImageUse | undefined) => use !== undefined && !onCard.has(imageKey(use));
  switch (content.kind) {
    case "links": {
      const at = content.items.findIndex((item) => webAddress(item.uri) === undefined);
      return at === -1 ? undefined : refusal("uri_scheme", `items/${at}/uri`);
    }
    case "contact":
      for (const [at, button] of content.buttons.entries()) {
        if (button.type === "link" && webAddress(button.uri) === undefined) {
          return refusal("uri_scheme", `buttons/${at}/uri`);
        }
        if (button.type === "email" && !PLAIN_ADDRESS.test(button.address)) {
          return refusal("email_invalid", `buttons/${at}/address`);
        }
      }
      return undefined;
    case "projects":
      for (const [at, item] of content.items.entries()) {
        if (item.uri !== undefined && webAddress(item.uri) === undefined) {
          return refusal("uri_scheme", `items/${at}/uri`);
        }
        if (isNew(item.image)) return refusal("image_new", `items/${at}/image`);
      }
      return undefined;
    case "embed":
      return webAddress(content.uri) === undefined ? refusal("uri_scheme", "uri") : undefined;
    case "article":
      if (webAddress(content.uri) === undefined) return refusal("uri_scheme", "uri");
      return isNew(content.cover) ? refusal("image_new", "cover") : undefined;
    case "pictures": {
      const seen = new Set<string>();
      for (const [at, use] of content.images.entries()) {
        if (isNew(use)) return refusal("image_new", `images/${at}`);
        if (seen.has(use.image.uri)) return refusal("image_repeat", `images/${at}`);
        seen.add(use.image.uri);
      }
      return undefined;
    }
    default:
      return undefined;
  }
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
  switch (content.kind) {
    case "code":
      return {
        $type: sh.unset.card.code.$type,
        fields: defined({ fileName: content.fileName, language: content.language, text: content.text }),
      };
    case "skills":
      return { $type: sh.unset.card.skills.$type, fields: { items: [...content.items] } };
    case "projects":
      return {
        $type: sh.unset.card.projects.$type,
        fields: defined({
          title: content.title,
          show: content.show,
          items: content.items.map((item) =>
            defined({
              title: item.title,
              tag: item.tag,
              description: item.description,
              uri: item.uri,
              image: item.image === undefined ? undefined : imageRef(item.image),
            }),
          ),
        }),
      };
    case "article":
      return {
        $type: sh.unset.card.article.$type,
        fields: defined({
          uri: content.uri,
          title: content.title,
          description: content.description,
          cover: content.cover === undefined ? undefined : imageRef(content.cover),
          publishedAt: content.publishedAt,
        }),
      };
    case "embed":
      return { $type: sh.unset.card.embed.$type, fields: defined({ uri: content.uri, title: content.title }) };
    case "pictures":
      return {
        $type: sh.unset.card.pictures.$type,
        fields: defined({ show: content.show, images: content.images.map(imageRef) }),
      };
    case "links":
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
    case "contact":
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
}

/** One image use as sh.unset.embed.defs#imageRef: the strong ref, alt text and crop the body gives. */
const imageRef = (use: ImageUse) =>
  defined({
    image: { uri: use.image.uri, cid: use.image.cid },
    alt: use.alt,
    crop:
      use.crop === undefined
        ? undefined
        : { aspect: use.crop.aspect, x: use.crop.x, y: use.crop.y, width: use.crop.width, height: use.crop.height },
  });

/** The fields this version writes in each nested entry; any other field of the stored entry is another app's. */
const NESTED = {
  image: ["image", "alt", "crop"],
  items: ["uri", "label", "description", "icon", "title", "tag", "image"],
  buttons: ["$type", "uri", "preset", "label", "address"],
} as const;

/** What names a nested entry across an edit: its image record, else its address, else its title. */
const identity = (entry: Record<string, unknown>): unknown =>
  objectOf(entry.image)?.uri ?? entry.uri ?? entry.address ?? entry.title;

/** `written` over the other fields of `stored`, and a project item's picture over the stored one when it is the same. */
function merged(written: Record<string, unknown>, stored: Record<string, unknown>, owned: readonly string[]) {
  const next: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(stored).filter(([key]) => !owned.includes(key))),
    ...written,
  };
  const image = objectOf(written.image);
  const storedImage = objectOf(stored.image);
  if (
    owned === NESTED.items &&
    image !== undefined &&
    storedImage !== undefined &&
    identity(image) === identity(storedImage)
  )
    next.image = merged(image, storedImage, NESTED.image);
  return next;
}

/** Each written entry over the first unused stored entry with the same identity. */
function keptList(written: unknown, stored: unknown, owned: readonly string[]): unknown {
  if (!Array.isArray(written)) return written;
  const pool = Array.isArray(stored) ? stored.map(objectOf) : [];
  return written.map((entry) => {
    const object = objectOf(entry);
    if (object === undefined || identity(object) === undefined) return entry;
    const at = pool.findIndex((candidate) => candidate !== undefined && identity(candidate) === identity(object));
    const match = at === -1 ? undefined : pool[at];
    if (match === undefined) return entry;
    pool[at] = undefined;
    return merged(object, match, owned);
  });
}

/** The written fields with every nested entry's unknown fields kept from the stored content. */
function withNestedExtras(fields: Record<string, unknown>, stored: Record<string, unknown>) {
  const cover = objectOf(fields.cover);
  const storedCover = objectOf(stored.cover);
  return defined({
    ...fields,
    items: keptList(fields.items, stored.items, NESTED.items),
    images: keptList(fields.images, stored.images, NESTED.image),
    buttons: keptList(fields.buttons, stored.buttons, NESTED.buttons),
    cover:
      cover !== undefined && storedCover !== undefined && identity(cover) === identity(storedCover)
        ? merged(cover, storedCover, NESTED.image)
        : fields.cover,
  });
}

/** The keys each kind's body owns in its content: the stored ones are replaced, absent ones removed. */
const OWNED: Readonly<Record<CardContent["kind"], readonly string[]>> = {
  links: ["title", "show", "items"],
  contact: ["heading", "text", "buttons"],
  code: ["fileName", "language", "text"],
  skills: ["items"],
  projects: ["title", "show", "items"],
  article: ["uri", "title", "description", "cover", "publishedAt"],
  pictures: ["show", "images"],
  embed: ["uri", "title"],
};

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

/** The body the owner's editor read, or undefined when the stored card breaks the lexicon. */
function readBody(stored: unknown): CardBody | UnknownCard | undefined {
  const record = parsedCard(stored);
  return record === undefined ? undefined : ownerCardBody(record);
}

/** The read body without `surface`, which content does not carry. */
function withoutSurface(body: CardBody): Readonly<Record<string, unknown>> {
  const read: Record<string, unknown> = { ...body };
  delete read.surface;
  return read;
}

/**
 * The stored card with `content` written in, or the first refusal. `published` holds the images (uri and CID, as
 * `imageKey` joins them) this save adds to the library from the member's drafts: a use may name them too. `changed` is false when the content is the body
 * the editor read, so the save writes nothing.
 */
export function saveContent(
  stored: unknown,
  content: CardContent,
  published: ReadonlySet<string> = new Set(),
):
  | { readonly ok: true; readonly record: Readonly<Record<string, unknown>>; readonly changed: boolean }
  | ContentRefusal {
  const record = objectOf(stored);
  const storedContent = objectOf(record?.content);
  const read = readBody(stored);
  if (record === undefined || storedContent === undefined || read === undefined || read.kind === "unknown") {
    return refusal("kind_mismatch");
  }
  if (read.kind !== content.kind) return refusal("kind_mismatch");
  if (isDeepStrictEqual(content, withoutSurface(read))) return { ok: true, record, changed: false };
  const { $type, fields } = lexiconContent(
    withoutInvisibleDeep(content),
    content.kind === "contact" ? unknownButtonsOf(storedContent) : [],
  );
  const early = readerRefusal(content, new Set([...imagesOf(read), ...published]));
  if (early !== undefined) return early;
  const kept = Object.fromEntries(Object.entries(storedContent).filter(([key]) => !OWNED[content.kind].includes(key)));
  const next = { ...record, content: { ...kept, $type, ...withNestedExtras(fields, storedContent) } };
  const invalid = lexiconRefusal({ content: next.content });
  return invalid ?? { ok: true, record: next, changed: true };
}

/**
 * A new card of the content's kind, checked as a content write is. It has no images of its own, so an image use must
 * name one in `published`, which this save adds from the member's drafts. Lists may be empty: the lexicon allows it,
 * the owner's read lists the card, and readers hide it until it has something to show (card-kinds.ts `cardBody`).
 */
export function createContent(
  content: CardContent,
  now: string,
  surface?: string,
  published: ReadonlySet<string> = new Set(),
): { readonly ok: true; readonly record: Readonly<Record<string, unknown>> } | ContentRefusal {
  const early = readerRefusal(content, published);
  if (early !== undefined) return early;
  const { $type, fields } = lexiconContent(withoutInvisibleDeep(content), []);
  const record = {
    $type: CARD_COLLECTION,
    content: { $type, ...fields },
    ...(surface === undefined ? {} : { surface }),
    createdAt: now,
  };
  return lexiconRefusal(record) ?? { ok: true, record };
}

/** The lexicon's first issue with the whole record, as a refusal naming its field, or undefined when it is valid. */
function lexiconRefusal(record: Readonly<Record<string, unknown>>): ContentRefusal | undefined {
  const parsed = card.$safeParse(fromJson({ ...record, $type: CARD_COLLECTION }));
  if (parsed.success) return undefined;
  const issue = parsed.reason.issues[0];
  if (issue === undefined) return refusal("content_invalid");
  const field = fieldOf(issue.path);
  if (issue.code !== "too_big") return refusal("content_invalid", field);
  if (Array.isArray(issue.input)) return refusal("list_too_long", field);
  return refusal(typeof issue.input === "string" ? "text_too_long" : "content_invalid", field);
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
