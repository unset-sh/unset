// The library images a gallery (sh.unset.gallery) or a markdown document (sh.unset.md.defs#document) shows, each an
// sh.unset.embed.defs#imageRef. A picture in the text must be one of the document's listed images, by its at:// URI;
// the lexicon allows any string there, so an http(s) or blob: image address is refused here. The text is read for
// pictures by Bun's CommonMark parser (https://bun.com/docs/runtime/markdown, an unstable API that the tests pin), so
// code, links and reference definitions count as a reader counts them.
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
 * Every way a reader may parse the text. GFM tables are optional, and a reader that drops raw HTML may or may not
 * recognize it first; each choice can turn text into a picture that another choice leaves as code.
 */
const READINGS: readonly Bun.markdown.Options[] = [
  {},
  { tables: false },
  { noHtmlBlocks: true, noHtmlSpans: true },
  { tables: false, noHtmlBlocks: true, noHtmlSpans: true },
];

/**
 * The picture destinations in the text, as written, in order: every picture of the first reading, then any picture
 * another reading finds that it did not. Code and links are not pictures.
 */
export function markdownImageDestinations(text: string): readonly string[] {
  const found: string[] = [];
  for (const [i, options] of READINGS.entries()) {
    const reading: string[] = [];
    Bun.markdown.render(
      text,
      {
        image: (_alt, { src }) => {
          reading.push(src);
          return "";
        },
      },
      options,
    );
    found.push(...(i === 0 ? reading : reading.filter((src) => !found.includes(src))));
  }
  return found;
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
