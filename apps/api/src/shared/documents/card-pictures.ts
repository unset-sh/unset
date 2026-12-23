// The pictures a card names: found, renamed or taken out wherever its content holds one, and what others may see of a card
// while a picture it shows is being deleted.
import { markdownImageDestinations } from "../records/document.ts";
import type { Did } from "../identity/index.ts";
import { type Narrowing, type PictureEnd, pictureKeys } from "./narrowing.ts";
import { IMAGE_COLLECTION } from "./page-commit.ts";
import { CARD_COLLECTION, type PublicRecordRead } from "./public-page.ts";

export const imageUri = (did: Did, rkey: string) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`;

const DOCUMENT = "sh.unset.md.defs#document";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

/** An sh.unset.embed.defs#imageRef: an object whose `image` is a strong ref. */
const imageRef = (value: unknown): { readonly uri: string; readonly cid: string } | undefined =>
  isObject(value) && isObject(value.image) && typeof value.image.uri === "string" && typeof value.image.cid === "string"
    ? { uri: value.image.uri, cid: value.image.cid }
    : undefined;
const refUri = (value: unknown) => imageRef(value)?.uri;

/** The record and version each image use in `value` names, at any depth, inside another use too. */
export function namedImages(value: unknown): readonly { readonly uri: string; readonly cid: string }[] {
  if (Array.isArray(value)) return value.flatMap(namedImages);
  if (!isObject(value)) return [];
  const ref = imageRef(value);
  return [...(ref === undefined ? [] : [ref]), ...Object.values(value).flatMap(namedImages)];
}

/** Every image URI an image use in `value` names, at any depth. */
export const imageUris = (value: unknown): Set<string> => new Set(namedImages(value).map((image) => image.uri));

/** `text` with each picture address `moved` maps replaced wherever it stands, when the text shows that picture. */
function withAddresses(text: string, moved: ReadonlyMap<string, { readonly uri: string }>): string {
  const shown = new Set(markdownImageDestinations(text));
  let next = text;
  for (const [uri, to] of moved)
    // A key goes on with any of these (atproto.com/specs/record-key), and is then another picture's.
    if (shown.has(uri) && uri !== to.uri)
      next = next.replaceAll(new RegExp(`${RegExp.escape(uri)}(?![A-Za-z0-9._:~-])`, "g"), () => to.uri);
  return next;
}

/** `value` with every image use whose URI `moved` maps naming that record instead, in a markdown document's text too. */
export function withImages(
  value: unknown,
  moved: ReadonlyMap<string, { readonly uri: string; readonly cid: string }>,
): unknown {
  if (Array.isArray(value)) return value.map((item) => withImages(item, moved));
  if (!isObject(value)) return value;
  const next: Json = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withImages(item, moved)]));
  const to = moved.get(refUri(value) ?? "");
  if (to !== undefined) next.image = { uri: to.uri, cid: to.cid };
  if (value.$type === DOCUMENT && typeof value.text === "string") next.text = withAddresses(value.text, moved);
  return next;
}

/** The most bytes a markdown document's text may have (sh.unset.md.defs#document `text.maxLength`). */
const MAX_TEXT_BYTES = 80_000;

/** What follows a picture's description: its destination, then a title or nothing. */
const DESTINATION = /\]\(\s*<?([^\s<>()]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** `text` without the pictures whose address is in `uris`. Reads the text once, however many brackets it has. */
function withoutPictures(text: string, uris: ReadonlySet<string>): string {
  const kept: string[] = [];
  let from = 0;
  for (const match of text.matchAll(DESTINATION)) {
    if (!uris.has(match[1] as string) || match.index < from) continue;
    // A description holds no `]`, so it starts after the last one.
    const after = Math.max(from, text.lastIndexOf("]", match.index - 1) + 1);
    const start = text.slice(after, match.index).indexOf("![");
    if (start < 0) continue;
    kept.push(text.slice(from, after + start));
    from = match.index + match[0].length;
  }
  return kept.join("") + text.slice(from);
}

/**
 * `value` without any use of `uris`: an array loses the item, an object the field, a markdown document the pictures in
 * its text. Undefined when the text still names one in a form not removed here, or is longer than a document may be.
 */
export function withoutImages(value: unknown, uris: ReadonlySet<string>): unknown {
  const named = (item: unknown) => uris.has(refUri(item) ?? "");
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    for (const item of value) {
      if (named(item)) continue;
      const next = withoutImages(item, uris);
      if (next === undefined) return undefined;
      kept.push(next);
    }
    return kept;
  }
  if (!isObject(value)) return value;
  const kept: Json = {};
  for (const [key, item] of Object.entries(value)) {
    if (named(item)) continue;
    const next = withoutImages(item, uris);
    if (next === undefined) return undefined;
    kept[key] = next;
  }
  if (value.$type === DOCUMENT && typeof value.text === "string") {
    if (Buffer.byteLength(value.text) > MAX_TEXT_BYTES) return undefined;
    const text = withoutPictures(value.text, uris);
    if (markdownImageDestinations(text).some((destination) => uris.has(destination))) return undefined;
    kept.text = text;
  }
  return kept;
}

/** Library records nobody else is shown in a card, by URI, up to their end or, undefined, in any card. */
export type GonePictures = ReadonlyMap<string, PictureEnd | undefined>;

/** The records of the pictures the member deleted, by the changes on record; of two ends the later one counts. */
export function gonePictures(did: Did, narrowings: readonly Narrowing[]): GonePictures {
  const gone = new Map<string, PictureEnd | undefined>();
  for (const [key, end] of narrowings.flatMap((row) => [...pictureKeys(row)])) {
    const uri = imageUri(did, key);
    const known = gone.get(uri);
    if (!gone.has(uri) || end === undefined || (known !== undefined && known.rev < end.rev)) gone.set(uri, end);
  }
  return gone;
}

/**
 * Card `value`, of the public repo's revision `rev` when the index knows it, as someone else may see it while `gone` are
 * being deleted, and once they are. Undefined when its text names one in a form not removed here.
 */
export function withoutGone(value: unknown, gone: GonePictures, rev?: string): unknown {
  if (!isObject(value)) return value;
  const named = namedImages(value.content);
  const means = (uri: string, end: PictureEnd | undefined): boolean => {
    if (end === undefined) return true;
    if (rev === undefined || rev > end.rev) return false;
    const uses = named.filter((use) => use.uri === uri);
    return end.now === undefined || uses.length === 0 || uses.some((use) => use.cid !== end.now);
  };
  const uris = new Set([...gone].flatMap(([uri, end]) => (means(uri, end) ? [uri] : [])));
  if (uris.size === 0) return value;
  const content = withoutImages(value.content, uris);
  return content === undefined ? undefined : { ...value, content };
}

/** `read` with every card `withoutGone`; one that cannot be shown so is left out as a whole. */
export function withoutPicturesIn(
  gone: GonePictures | undefined,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): typeof read {
  if (gone === undefined || gone.size === 0) return read;
  return async (collection, rkey) => {
    const found = await read(collection, rkey);
    if (!found.ok || collection !== CARD_COLLECTION) return found;
    const value = withoutGone(found.value, gone, found.rev);
    return value === undefined ? { ok: false, reason: "not_found" } : { ...found, value };
  };
}
