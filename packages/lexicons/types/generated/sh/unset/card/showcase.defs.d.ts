import { l } from '@atproto/lex-schema';
import * as EmbedDefs from '../embed/defs.defs.ts';
declare const $nsid = "sh.unset.card.showcase";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: a showcase of titled items such as projects, writing or talks. */
type Main = {
    $type?: 'sh.unset.card.showcase';
    /**
     * Heading shown above the items.
     */
    title?: string;
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
    layout?: 'list' | 'carousel' | 'grid' | l.UnknownString;
    /**
     * In display order.
     */
    items: Item[];
};
export type { Main };
/** A card body: a showcase of titled items such as projects, writing or talks. */
declare const main: l.TypedObjectSchema<"sh.unset.card.showcase", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.showcase";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.showcase", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.showcase";
        title?: string
        /**
         * How readers arrange the items. Absent or unknown means carousel.
         */
         | undefined;
        layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
        items: Item[];
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.showcase";
        title?: string
        /**
         * How readers arrange the items. Absent or unknown means carousel.
         */
         | undefined;
        layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
        items: Item[];
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.showcase"
    /**
     * Heading shown above the items.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the items. Absent or unknown means carousel.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Item[];
}>;
/** One item. */
type Item = {
    $type?: 'sh.unset.card.showcase#item';
    /**
     * The item's title.
     */
    title: string;
    /**
     * Short label shown above the title, such as a year or a kind.
     */
    tag?: string;
    /**
     * A few lines about the item.
     */
    description?: string;
    /**
     * Where the item leads. An http or https URL; readers ignore any other scheme.
     */
    uri?: l.UriString;
    /**
     * A library image for this item, with alt text and an optional crop. Not a blob.
     */
    image?: EmbedDefs.ImageRef;
};
export type { Item };
/** One item. */
declare const item: l.TypedObjectSchema<"sh.unset.card.showcase#item", l.Validator<Item, Item>>;
export { item };
