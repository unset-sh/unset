// The pictures a card names: found, renamed or taken out wherever its content holds one, and what others may see of a card
// while a picture it shows is being deleted.
import { fromJson, sh } from "@unset-sh/lexicons";
import { markdownImageDestinations, parseDocument, withoutMarkdownImages } from "../records/document.ts";
import type { Did } from "../identity/index.ts";
import { bothVersions, type Narrowing, type PictureEnd, pictureKeys } from "./narrowing.ts";
import { IMAGE_COLLECTION } from "./page-commit.ts";
import { CARD_COLLECTION, type Had, type PublicRecordRead } from "./public-page.ts";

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

/**
 * `namedImages` of a card's content that a reader is shown: a markdown document may list a picture its text no longer
 * has.
 */
export function shownImages(content: unknown): ReturnType<typeof namedImages> {
  const uses = namedImages(content);
  if (!isObject(content) || content.$type !== DOCUMENT || typeof content.text !== "string") return uses;
  const shown = new Set(markdownImageDestinations(content.text));
  return uses.filter(({ uri }) => shown.has(uri));
}

/** Every image URI an image use in `value` names, at any depth. */
export const imageUris = (value: unknown): Set<string> => new Set(namedImages(value).map((image) => image.uri));

/** What a record key may hold (atproto.com/specs/record-key): an address followed by one of these is another picture's. */
const KEY = "[A-Za-z0-9._:~-]";

/**
 * `text` with each picture address `moved` maps replaced where the text shows that picture, and nowhere else: not in its
 * words, its code or a link. Each place gets an address of its own first, and the parser says which of them are pictures.
 */
function withAddresses(text: string, moved: ReadonlyMap<string, { readonly uri: string }>): string {
  const from = [...moved].flatMap(([uri, to]) => (uri === to.uri ? [] : [RegExp.escape(uri)]));
  if (from.length === 0) return text;
  const places = new RegExp(`(?:${from.join("|")})(?!${KEY})`, "g");
  let at = 0;
  const shown = new Set(markdownImageDestinations(text.replaceAll(places, (uri) => `${uri}~${(at += 1)}`)));
  at = 0;
  return text.replaceAll(places, (uri) => (shown.has(`${uri}~${(at += 1)}`) ? (moved.get(uri)?.uri ?? uri) : uri));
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

/** Whether `card` is as the lexicon has it, and a markdown document lists the pictures its text shows. */
function isWhole(card: Json): boolean {
  try {
    if (!sh.unset.card.$safeParse(fromJson({ ...card, $type: CARD_COLLECTION })).success) return false;
  } catch {
    return false;
  }
  return !isObject(card.content) || card.content.$type !== DOCUMENT || parseDocument(card.content).ok;
}

/**
 * Card `card` with its pictures named as `moved` says. Undefined when that would break it: a text that is too long by it,
 * or one picture named twice. One that was broken before is only renamed.
 */
export function renamedCard(card: Json, moved: Parameters<typeof withImages>[1]): Json | undefined {
  const next = { ...card, content: withImages(card.content, moved) };
  return isWhole(next) || !isWhole(card) ? next : undefined;
}

/** Whether `value` names the picture at `uri` anywhere but in a text's words, which show no picture. */
export function stillNames(value: unknown, uri: string): boolean {
  if (typeof value === "string") return new RegExp(`${RegExp.escape(uri)}(?!${KEY})`).test(value);
  if (Array.isArray(value)) return value.some((item) => stillNames(item, uri));
  if (!isObject(value)) return false;
  return Object.entries(value).some(([key, item]) =>
    value.$type === DOCUMENT && key === "text" && typeof item === "string"
      ? markdownImageDestinations(item).includes(uri)
      : stillNames(item, uri),
  );
}

/** The most bytes a markdown document's text may have (sh.unset.md.defs#document `text.maxLength`). */
const MAX_TEXT_BYTES = 80_000;

/**
 * `value` without any use of `uris`: an array loses the item, an object the field, a markdown document the pictures in
 * its text. Undefined when the text still names one in a form not removed here, or is longer than a document may be.
 * `means`: whether a use of one of them means the picture that goes; left out, each does.
 */
export function withoutImages(
  value: unknown,
  uris: ReadonlySet<string>,
  means: (use: { readonly uri: string; readonly cid: string }) => boolean = () => true,
): unknown {
  const named = (item: unknown) => {
    const ref = imageRef(item);
    return ref !== undefined && uris.has(ref.uri) && means(ref);
  };
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    for (const item of value) {
      if (named(item)) continue;
      const next = withoutImages(item, uris, means);
      if (next === undefined) return undefined;
      kept.push(next);
    }
    return kept;
  }
  if (!isObject(value)) return value;
  const kept: Json = {};
  for (const [key, item] of Object.entries(value)) {
    if (named(item)) continue;
    const next = withoutImages(item, uris, means);
    if (next === undefined) return undefined;
    kept[key] = next;
  }
  if (value.$type === DOCUMENT && typeof value.text === "string") {
    if (Buffer.byteLength(value.text) > MAX_TEXT_BYTES) return undefined;
    // A picture in the text is the version the document lists.
    const others = new Set(namedImages(value.images).flatMap((use) => (means(use) ? [] : [use.uri])));
    const going = uris.difference(others);
    const text = withoutMarkdownImages(value.text, going);
    if (text === undefined) return undefined;
    kept.text = text;
  }
  return kept;
}

/** Library records nobody else is shown in a card, by URI, up to their end or, without one, in any card. */
export type GonePictures = ReadonlyMap<string, PictureEnd>;

/** The records of the pictures the member deleted, by the changes on record; of two ends the later one counts. */
export function gonePictures(did: Did, narrowings: readonly Narrowing[]): GonePictures {
  const gone = new Map<string, PictureEnd>();
  for (const [key, end] of narrowings.flatMap((row) => [...pictureKeys(row)])) {
    const uri = imageUri(did, key);
    const known = gone.get(uri);
    const { rev, now } =
      known === undefined || (known.rev !== undefined && (end.rev === undefined || known.rev < end.rev)) ? end : known;
    gone.set(uri, { rev, now, ...bothVersions(known, end) });
  }
  return gone;
}

/**
 * Card `value` as someone else may see it while `gone` are being deleted, and once they are. `had`: of the public repo's
 * card, how the index has it, null when it has not got it; left out for a card in a space, which nobody sees being
 * written. There a key means another picture only in a card that names a version other than those that were deleted, or
 * when none of these is known, the version put there since. In the public repo a key means another picture by now only in a version that was seen being written since the deletion: a repo that was put
 * back to an earlier state has the old card at a later revision (narrowing.ts `isCurrent`). Undefined when its text names
 * one in a form not removed here.
 */
export function withoutGone(value: unknown, gone: GonePictures, had?: Had | null): unknown {
  if (!isObject(value)) return value;
  const named = namedImages(value.content);
  const means = (uri: string, end: PictureEnd): boolean => {
    if (end.rev === undefined) return true;
    if (had?.live === true && had.since !== null && had.since > end.rev) return false;
    const uses = named.filter((use) => use.uri === uri);
    if (had === undefined && uses.length > 0 && end.was !== undefined)
      return uses.some((use) => end.was?.includes(use.cid));
    return end.now === undefined || uses.length === 0 || uses.some((use) => use.cid !== end.now);
  };
  const uris = new Set([...gone].flatMap(([uri, end]) => (means(uri, end) ? [uri] : [])));
  if (uris.size === 0) return value;
  const content = withoutImages(value.content, uris);
  return content === undefined ? undefined : { ...value, content };
}

/** `read` with every card `withoutGone`; one that cannot be shown so is left out as a whole. `from`: what it reads. */
export function withoutPicturesIn(
  gone: GonePictures | undefined,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
  from: "public repo" | "space" = "space",
): typeof read {
  if (gone === undefined || gone.size === 0) return read;
  return async (collection, rkey) => {
    const found = await read(collection, rkey);
    if (!found.ok || collection !== CARD_COLLECTION) return found;
    const value = withoutGone(found.value, gone, from === "space" ? undefined : (found.indexed ?? null));
    return value === undefined ? { ok: false, reason: "not_found" } : { ...found, value };
  };
}
