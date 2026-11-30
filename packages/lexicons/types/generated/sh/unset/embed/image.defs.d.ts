import { l } from '@atproto/lex-schema';
import * as EmbedDefs from './defs.defs.ts';
declare const $nsid = "sh.unset.embed.image";
type $nsid = typeof $nsid;
export { $nsid };
/** One image in an account's library: a single processed file and its pixel size. Records that show it point at this record with sh.unset.embed.defs#imageRef, which carries the alt text and any crop for that use. */
type Main = {
    $type: 'sh.unset.embed.image';
    /**
     * The image file. Readers never hand it to a browser without checking its type; the declared type may be wrong.
     */
    image: l.BlobRef;
    /**
     * The file's exact pixel size.
     */
    aspectRatio: EmbedDefs.AspectRatio;
    /**
     * When the image was added to the library.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** One image in an account's library: a single processed file and its pixel size. Records that show it point at this record with sh.unset.embed.defs#imageRef, which carries the alt text and any crop for that use. */
declare const main: l.RecordSchema<"tid", "sh.unset.embed.image", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.embed.image";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.embed.image", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        image: l.BlobRef;
        aspectRatio: EmbedDefs.AspectRatio;
        createdAt: l.DatetimeString;
        $type: "sh.unset.embed.image";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        image: l.BlobRef;
        aspectRatio: EmbedDefs.AspectRatio;
        createdAt: l.DatetimeString;
        $type: "sh.unset.embed.image";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    image: l.BlobRef;
    aspectRatio: EmbedDefs.AspectRatio;
    createdAt: l.DatetimeString;
    $type: "sh.unset.embed.image";
}>;
