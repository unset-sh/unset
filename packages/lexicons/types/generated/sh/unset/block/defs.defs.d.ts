import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.block.defs";
type $nsid = typeof $nsid;
export { $nsid };
/** An image stored as a blob in the repository of the record that holds the block, with its alt text and proportions. */
type Image = {
    $type?: 'sh.unset.block.defs#image';
    /**
     * The image file. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong.
     */
    image: l.BlobRef;
    /**
     * Alt text for people who cannot see the image. An empty string means the image is decorative.
     */
    alt: string;
    /**
     * The image's proportions, so a reader can reserve its space before it loads.
     */
    aspectRatio: AspectRatio;
    /**
     * Text shown under the image, where the reader shows one.
     */
    caption?: string;
};
export type { Image };
/** An image stored as a blob in the repository of the record that holds the block, with its alt text and proportions. */
declare const image: l.TypedObjectSchema<"sh.unset.block.defs#image", l.Validator<Image, Image>>;
export { image };
/** Width to height. It may be approximate. Readers clamp extreme proportions. Same shape as app.bsky.embed.defs#aspectRatio. */
type AspectRatio = {
    $type?: 'sh.unset.block.defs#aspectRatio';
    width: number;
    height: number;
};
export type { AspectRatio };
/** Width to height. It may be approximate. Readers clamp extreme proportions. Same shape as app.bsky.embed.defs#aspectRatio. */
declare const aspectRatio: l.TypedObjectSchema<"sh.unset.block.defs#aspectRatio", l.Validator<AspectRatio, AspectRatio>>;
export { aspectRatio };
