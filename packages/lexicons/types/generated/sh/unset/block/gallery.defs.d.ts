import { l } from '@atproto/lex-schema';
import * as BlockDefs from './defs.defs.ts';
declare const $nsid = "sh.unset.block.gallery";
type $nsid = typeof $nsid;
export { $nsid };
/** A gallery: one image, or a set of up to 100 shown together. */
type Main = {
    $type?: 'sh.unset.block.gallery';
    /**
     * Heading shown above the gallery.
     */
    title?: string;
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
    fit?: 'contain' | 'cover' | l.UnknownString;
    /**
     * In display order. One image shows alone; more show as a gallery.
     */
    images: BlockDefs.Image[];
};
export type { Main };
/** A gallery: one image, or a set of up to 100 shown together. */
declare const main: l.TypedObjectSchema<"sh.unset.block.gallery", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.block.gallery";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.block.gallery", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.block.gallery";
        title?: string
        /**
         * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
         */
         | undefined;
        fit?: ("contain" | "cover" | l.UnknownString) | undefined;
        images: BlockDefs.Image[];
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.block.gallery";
        title?: string
        /**
         * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
         */
         | undefined;
        fit?: ("contain" | "cover" | l.UnknownString) | undefined;
        images: BlockDefs.Image[];
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.block.gallery"
    /**
     * Heading shown above the gallery.
     */
     | undefined;
    title?: string
    /**
     * contain shows each image whole in its own proportions; cover crops them to fill their space, as CSS object-fit does. Absent or unknown means contain.
     */
     | undefined;
    fit?: ("contain" | "cover" | l.UnknownString) | undefined;
    images: BlockDefs.Image[];
}>;
