import type { Crop, ImageUse } from "./cards.ts";
import { type DraftImage, type ImageWrite, isDraftImage, type ItemContent } from "./content-model.ts";

/**
 * The picture described as `alt` (trimmed), in the read's key order (image or draft, alt, crop). Its library image or
 * draft and its crop stay exactly as they were: a save may name only an image already on the card (`image_new`) or a
 * draft.
 */
export const withAlt = <U extends ImageWrite>(use: U, alt: string): U =>
  ({
    ...(isDraftImage(use) ? { draft: use.draft } : { image: use.image }),
    alt: alt.trim(),
    ...(use.crop === undefined ? {} : { crop: use.crop }),
  }) as U;

/** The picture shown through `crop`, or whole for none, in the read's key order (image or draft, alt, crop). */
export const withCrop = <U extends ImageWrite>(use: U, crop: Crop | undefined): U =>
  ({
    ...(isDraftImage(use) ? { draft: use.draft } : { image: use.image }),
    alt: use.alt,
    ...(crop === undefined ? {} : { crop }),
  }) as U;

/** A new picture's use: its draft, with no description yet. */
export const draftUse = (draft: string): DraftImage => ({ draft, alt: "" });

/** The image uses `content` holds, by place: each picture, each project's picture (or none), an article's cover. */
function usesOf(content: ItemContent): readonly (ImageWrite | undefined)[] {
  switch (content.kind) {
    case "pictures":
      return content.images;
    case "projects":
      return content.items.map((item) => item.image);
    case "article":
      return [content.cover];
    default:
      return [];
  }
}

/**
 * The library image each draft `sent` named became, by draft id, read from the card a save wrote (`read`): the image
 * use at the draft's place, when the card holds as many uses as were sent and the one there is a library image with
 * the draft's description and crop. A save publishes each draft where it was sent (apps/api src/domains/profile/
 * own-documents.ts), and the answer names no images, so the card's own fields are the evidence.
 */
export function publishedDrafts(sent: ItemContent, read: ItemContent | null): Map<string, ImageUse["image"]> {
  const published = new Map<string, ImageUse["image"]>();
  if (read === null || read.kind !== sent.kind) return published;
  const before = usesOf(sent);
  const after = usesOf(read);
  if (before.length !== after.length) return published;
  before.forEach((use, at) => {
    const now = after[at];
    if (use === undefined || now === undefined || !isDraftImage(use) || isDraftImage(now)) return;
    if (now.alt === use.alt && JSON.stringify(now.crop) === JSON.stringify(use.crop))
      published.set(use.draft, now.image);
  });
  return published;
}

/** `use` as the library image its draft became, when `published` names it; else as it is. */
function publishedUse<U extends ImageWrite | undefined>(use: U, published: ReadonlyMap<string, ImageUse["image"]>) {
  if (use === undefined || !isDraftImage(use)) return use;
  const image = published.get(use.draft);
  if (image === undefined) return use;
  return { image, alt: use.alt, ...(use.crop === undefined ? {} : { crop: use.crop }) } satisfies ImageUse;
}

/**
 * `content` with every draft `published` names as the library image it became, keeping its description and crop as
 * they stand in `content`, so a draft the member described again while the save was out keeps the new description.
 */
export function withPublished(content: ItemContent, published: ReadonlyMap<string, ImageUse["image"]>): ItemContent {
  if (published.size === 0) return content;
  switch (content.kind) {
    case "pictures":
      return { ...content, images: content.images.map((use) => publishedUse(use, published)) };
    case "projects":
      return {
        ...content,
        items: content.items.map((item) =>
          item.image === undefined ? item : { ...item, image: publishedUse(item.image, published) },
        ),
      };
    case "article":
      return content.cover === undefined ? content : { ...content, cover: publishedUse(content.cover, published) };
    default:
      return content;
  }
}
