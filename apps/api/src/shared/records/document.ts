// The library images a gallery (sh.unset.gallery) or a markdown document (sh.unset.md.defs#document) shows, each an
// sh.unset.embed.defs#imageRef. A picture in the text must be one of the listed images by at:// URI; the text is read
// by Bun's CommonMark parser (an unstable API that the tests pin), so code and links count as a reader counts them.
import { fromJson, sh } from "@unset-sh/lexicons";
import { type Crop, parseCrop } from "./image.ts";

const IMAGE_COLLECTION = sh.unset.embed.image.$nsid;
const gallery = sh.unset.gallery;

/** One use of a library image: the strong ref, the alt text and a crop that passed parseCrop. */
export type ImageUse = {
  readonly image: { readonly uri: string; readonly cid: string };
  readonly alt: string;
  readonly crop?: Crop;
};
export type Document = { readonly text: string; readonly images?: readonly ImageUse[] };
export type Gallery = {
  readonly $type: typeof gallery.$type;
  readonly title?: string;
  readonly images: readonly ImageUse[];
  readonly createdAt: string;
};

/**
 * Every way a reader may parse the text: GFM tables and raw HTML handling vary, and each choice can turn text into a
 * picture that another leaves as code.
 */
const READINGS: readonly Bun.markdown.Options[] = [
  {},
  { tables: false },
  { noHtmlBlocks: true, noHtmlSpans: true },
  { tables: false, noHtmlBlocks: true, noHtmlSpans: true },
];

/** A picture in a text: its destination and its description, as plain words. */
export type MarkdownImage = { readonly src: string; readonly alt: string };

/**
 * The pictures in the text, in order: those of the first reading, then any another reading finds. Code and links are
 * not pictures.
 */
export function markdownImages(text: string): readonly MarkdownImage[] {
  const found: MarkdownImage[] = [];
  const known = new Set<string>();
  for (const [i, options] of READINGS.entries()) {
    const reading: MarkdownImage[] = [];
    Bun.markdown.render(
      text,
      {
        image: (alt, { src }) => {
          reading.push({ src, alt });
          return "";
        },
      },
      options,
    );
    for (const image of reading) if (i === 0 || !known.has(image.src)) found.push(image);
    for (const { src } of reading) known.add(src);
  }
  return found;
}

/** The destinations of `markdownImages`. */
export const markdownImageDestinations = (text: string): readonly string[] =>
  markdownImages(text).map(({ src }) => src);

/** From the address to the end of its picture: a title of ordinary length or none, then the bracket. */
const PICTURE_END = />?(?:\s+(?:"(?:\\.|[^"\\]){0,1000}"|'(?:\\.|[^'\\]){0,1000}'|\((?:\\.|[^()\\]){0,1000}\)))?\s*\)/y;
/** Where a picture may start: `![`, passing over what a backslash takes the meaning away from. */
const PICTURE_START = /\\[^]|!\[/g;
/** The most places a picture may start or end in a text one is cut out of: far more than a card shows. */
const MOST_PLACES = 1_000;

/** Letters that are not in `text`: always as many, so that marking a text cannot make it much longer. */
function unusedMark(text: string): string | undefined {
  for (let tries = 0; tries < 5; tries += 1) {
    const mark = `x${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}x`;
    if (!text.includes(mark)) return mark;
  }
  return undefined;
}

/**
 * `text` without its pictures whose destination is in `gone`, every other byte as it was. Undefined when it shows one in
 * a way that cannot be cut out alone, such as by a link reference, or has too many places to look at.
 *
 * Bun's parser gives no positions, so it is asked: each place a picture may start and end gets a mark no text has, and
 * a cut goes from the mark drawn right before a picture to the one right after it.
 */
export function withoutMarkdownImages(text: string, gone: ReadonlySet<string>): string | undefined {
  const before = markdownImageDestinations(text);
  if (!before.some((src) => gone.has(src))) return text;
  const mark = unusedMark(text);
  const starts = [...text.matchAll(PICTURE_START)].flatMap(({ 0: found, index }) => (found === "![" ? [index] : []));
  if (mark === undefined || starts.length > MOST_PLACES) return undefined;
  const inserts: { readonly at: number; readonly text: string }[] = [];
  const ends: number[] = [];
  for (const { 0: open, index } of text.matchAll(/\]\(\s*<?/g)) {
    const from = index + open.length;
    const uri = /[^\s<>()]*/y;
    uri.lastIndex = from;
    const [src = ""] = uri.exec(text) ?? [];
    PICTURE_END.lastIndex = from + src.length;
    if (!gone.has(src) || !PICTURE_END.test(text)) continue;
    // The address gets the number of its end, so that the parser's picture can be told from another with the same one.
    inserts.push({ at: from + src.length, text: `~${ends.length}` }, { at: PICTURE_END.lastIndex, text: `${mark}e` });
    ends.push(PICTURE_END.lastIndex);
    if (ends.length > MOST_PLACES) return undefined;
  }
  // After the ends: where one picture follows another, the first one's end comes first.
  for (const [i, at] of starts.entries()) inserts.push({ at, text: `${mark}${i}s` });
  let marked = "";
  let done = 0;
  for (const { at, text: insert } of inserts.toSorted((a, b) => a.at - b.at)) {
    marked += text.slice(done, at) + insert;
    done = at;
  }
  marked += text.slice(done);

  const cuts = new Map<number, number>();
  const drawn = new RegExp(`${mark}(\\d+)s\u0001(\\d+)\u0001${mark}e`, "g");
  for (const options of READINGS) {
    const image = (_alt: string, { src }: { src: string }) => `\u0001${/~(\d+)$/.exec(src)?.[1] ?? ""}\u0001`;
    for (const [, start, end] of Bun.markdown.render(marked, { image }, options).matchAll(drawn))
      cuts.set(starts[Number(start)] as number, ends[Number(end)] as number);
  }
  let left = "";
  let from = 0;
  for (const [start, end] of [...cuts].toSorted(([a], [b]) => a - b)) {
    if (start < from) return undefined;
    left += text.slice(from, start);
    from = end;
  }
  left += text.slice(from);
  // Nothing else may have become a picture, or stopped being one, by what is next to it now.
  const [now, kept] = [markdownImageDestinations(left), before.filter((src) => !gone.has(src))];
  return now.length === kept.length && now.every((src, at) => src === kept[at]) ? left : undefined;
}

function lexValue<T>(
  safeParse: (input: unknown) => { success: true; value: T } | { success: false },
  raw: unknown,
): T | undefined {
  try {
    const result = safeParse(fromJson(raw));
    return result.success ? result.value : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a strong ref names a record of the library image collection: at://<authority>/<collection>/<rkey>. */
function isLibraryImage(uri: string): boolean {
  if (!uri.startsWith("at://") || /[?#]/.test(uri)) return false;
  const [authority, collection, rkey, ...rest] = uri.slice("at://".length).split("/");
  return !!authority && collection === IMAGE_COLLECTION && !!rkey && rest.length === 0;
}

/** The uses with only their lexicon fields, or undefined when a crop fails parseCrop. */
export function imageUses(refs: readonly sh.unset.embed.defs.ImageRef[]): readonly ImageUse[] | undefined {
  const uses: ImageUse[] = [];
  for (const ref of refs) {
    const use = { image: { uri: ref.image.uri, cid: ref.image.cid }, alt: ref.alt };
    if (ref.crop === undefined) {
      uses.push(use);
      continue;
    }
    const crop = parseCrop(ref.crop);
    if (!crop.ok) return undefined;
    uses.push({ ...use, crop: crop.crop });
  }
  return uses;
}

const repeats = (uses: readonly ImageUse[]) => new Set(uses.map((use) => use.image.uri)).size !== uses.length;

/** A gallery from untrusted input: the lexicon's record, each use a library image listed once. */
export function parseGallery(
  raw: unknown,
): { ok: true; gallery: Gallery } | { ok: false; code: "gallery_invalid" | "image_repeat" } {
  const record = lexValue(gallery.$safeParse, raw);
  const uses = record && imageUses(record.images);
  if (!record || !uses || !uses.every((use) => isLibraryImage(use.image.uri))) {
    return { ok: false, code: "gallery_invalid" };
  }
  if (repeats(uses)) return { ok: false, code: "image_repeat" };
  const title = record.title === undefined ? {} : { title: record.title };
  return { ok: true, gallery: { $type: gallery.$type, ...title, images: uses, createdAt: record.createdAt } };
}

/**
 * A markdown document from untrusted input: the lexicon's object, each listed use a library image listed once, and
 * every picture in the text the at:// URI of a listed use.
 */
export function parseDocument(
  raw: unknown,
): { ok: true; document: Document } | { ok: false; code: "document_invalid" | "image_address" | "image_repeat" } {
  const document = lexValue(sh.unset.md.defs.document.$safeParse, raw);
  if (!document) return { ok: false, code: "document_invalid" };
  const uses = document.images === undefined ? [] : imageUses(document.images);
  if (!uses) return { ok: false, code: "document_invalid" };
  if (repeats(uses)) return { ok: false, code: "image_repeat" };
  if (!uses.every((use) => isLibraryImage(use.image.uri))) return { ok: false, code: "image_address" };
  const listed = new Set(uses.map((use) => use.image.uri));
  if (!markdownImageDestinations(document.text).every((destination) => listed.has(destination))) {
    return { ok: false, code: "image_address" };
  }
  const images = document.images === undefined ? {} : { images: uses };
  return { ok: true, document: { text: document.text, ...images } };
}
