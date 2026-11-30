import { l } from '@atproto/lex-schema';
import * as EmbedDefs from './embed/defs.defs.ts';
declare const $nsid = "sh.unset.gallery";
type $nsid = typeof $nsid;
export { $nsid };
/** An ordered set of library images, each with its own alt text and optional crop. */
type Main = {
    $type: 'sh.unset.gallery';
    /**
     * Name of the gallery, where the reader shows one.
     */
    title?: string;
    /**
     * The images, in the order they are shown.
     */
    images: EmbedDefs.ImageRef[];
    /**
     * When the gallery was first created.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** An ordered set of library images, each with its own alt text and optional crop. */
declare const main: l.RecordSchema<"tid", "sh.unset.gallery", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.gallery";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.gallery", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        title?: string
        /**
         * The images, in the order they are shown.
         */
         | undefined;
        images: EmbedDefs.ImageRef[];
        createdAt: l.DatetimeString;
        $type: "sh.unset.gallery";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        title?: string
        /**
         * The images, in the order they are shown.
         */
         | undefined;
        images: EmbedDefs.ImageRef[];
        createdAt: l.DatetimeString;
        $type: "sh.unset.gallery";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    title?: string
    /**
     * The images, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    createdAt: l.DatetimeString;
    $type: "sh.unset.gallery";
}>;
