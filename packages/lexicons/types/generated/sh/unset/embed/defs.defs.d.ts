import { l } from '@atproto/lex-schema';
import * as RepoStrongRef from '../../../com/atproto/repo/strongRef.defs.ts';
declare const $nsid = "sh.unset.embed.defs";
type $nsid = typeof $nsid;
export { $nsid };
/** The exact pixel width and height of the stored image file. Same fields as app.bsky.embed.defs#aspectRatio. */
type AspectRatio = {
    $type?: 'sh.unset.embed.defs#aspectRatio';
    width: number;
    height: number;
};
export type { AspectRatio };
/** The exact pixel width and height of the stored image file. Same fields as app.bsky.embed.defs#aspectRatio. */
declare const aspectRatio: l.TypedObjectSchema<"sh.unset.embed.defs#aspectRatio", l.Validator<AspectRatio, AspectRatio>>;
export { aspectRatio };
/** A window on the stored image, in parts of 10000 per axis: x and width are parts of the image width, y and height are parts of the image height, and 0,0 is the top-left. The window must fit (x + width and y + height at most 10000) and match its aspect in pixels: with the image's aspectRatio Aw by Ah, 1:1 means width * Aw == height * Ah, 16:9 means 9 * width * Aw == 16 * height * Ah, and 9:16 means 16 * width * Aw == 9 * height * Ah. Readers show the full frame when a window fails either rule. */
type Crop = {
    $type?: 'sh.unset.embed.defs#crop';
    /**
     * Shape of the window as width:height.
     */
    aspect: '1:1' | '9:16' | '16:9';
    x: number;
    y: number;
    width: number;
    height: number;
};
export type { Crop };
/** A window on the stored image, in parts of 10000 per axis: x and width are parts of the image width, y and height are parts of the image height, and 0,0 is the top-left. The window must fit (x + width and y + height at most 10000) and match its aspect in pixels: with the image's aspectRatio Aw by Ah, 1:1 means width * Aw == height * Ah, 16:9 means 9 * width * Aw == 16 * height * Ah, and 9:16 means 16 * width * Aw == 9 * height * Ah. Readers show the full frame when a window fails either rule. */
declare const crop: l.TypedObjectSchema<"sh.unset.embed.defs#crop", l.Validator<Crop, Crop>>;
export { crop };
/** One use of a library image: which record, its alt text here, and an optional window. Readers show nothing for a use whose image record is missing. */
type ImageRef = {
    $type?: 'sh.unset.embed.defs#imageRef';
    /**
     * The sh.unset.embed.image record and the version of it this use was made with.
     */
    image: RepoStrongRef.Main;
    /**
     * Alt text for people who cannot see the image, for this use. An empty string means the image is decorative here.
     */
    alt: string;
    /**
     * The part of the image to show. Absent, or a window that fails the crop rules, means the full frame.
     */
    crop?: Crop;
};
export type { ImageRef };
/** One use of a library image: which record, its alt text here, and an optional window. Readers show nothing for a use whose image record is missing. */
declare const imageRef: l.TypedObjectSchema<"sh.unset.embed.defs#imageRef", l.Validator<ImageRef, ImageRef>>;
export { imageRef };
/** Pictures shown together: uses of library images (sh.unset.embed.image), not copies of them. A crop is a window on the stored image; the file is not changed. Deleting an image record leaves a dangling reference here, which shows nothing. */
type Pictures = {
    $type?: 'sh.unset.embed.defs#pictures';
    /**
     * The images, in the order they are shown.
     */
    images: ImageRef[];
};
export type { Pictures };
/** Pictures shown together: uses of library images (sh.unset.embed.image), not copies of them. A crop is a window on the stored image; the file is not changed. Deleting an image record leaves a dangling reference here, which shows nothing. */
declare const pictures: l.TypedObjectSchema<"sh.unset.embed.defs#pictures", l.Validator<Pictures, Pictures>>;
export { pictures };
