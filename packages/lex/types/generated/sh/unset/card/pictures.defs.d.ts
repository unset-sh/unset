import { l } from '@atproto/lex-schema';
import * as EmbedDefs from '../embed/defs.defs.ts';
declare const $nsid = "sh.unset.card.pictures";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: pictures from the account's library (sh.unset.embed.image), shown together. They are uses of the library images, not copies: a crop is a window on the stored image, and a deleted image record leaves a reference that shows nothing. */
type Main = {
    $type?: 'sh.unset.card.pictures';
    /**
     * The pictures, in the order they are shown.
     */
    images: EmbedDefs.ImageRef[];
    /**
     * How readers show the pictures: the first one alone, one at a time with arrows, or a mosaic. Absent or unknown means carousel. Readers may show one picture when the card is too small for more.
     */
    show?: 'one' | 'carousel' | 'mosaic' | l.UnknownString;
};
export type { Main };
/** A card body: pictures from the account's library (sh.unset.embed.image), shown together. They are uses of the library images, not copies: a crop is a window on the stored image, and a deleted image record leaves a reference that shows nothing. */
declare const main: l.TypedObjectSchema<"sh.unset.card.pictures", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.pictures";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.pictures", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.pictures";
        images: EmbedDefs.ImageRef[];
        show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.pictures";
        images: EmbedDefs.ImageRef[];
        show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.pictures"
    /**
     * The pictures, in the order they are shown.
     */
     | undefined;
    images: EmbedDefs.ImageRef[];
    show?: ("one" | "carousel" | "mosaic" | l.UnknownString) | undefined;
}>;
