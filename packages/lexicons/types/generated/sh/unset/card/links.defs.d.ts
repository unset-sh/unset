import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.card.links";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: a set of links, such as accounts on other sites. Readers never fetch the linked site to find an icon or a name: they use the link's own icon, else their own list of known sites. */
type Main = {
    $type?: 'sh.unset.card.links';
    /**
     * Heading shown above the links.
     */
    title?: string;
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
    layout?: 'list' | 'carousel' | 'grid' | l.UnknownString;
    /**
     * In display order.
     */
    items: Link[];
};
export type { Main };
/** A card body: a set of links, such as accounts on other sites. Readers never fetch the linked site to find an icon or a name: they use the link's own icon, else their own list of known sites. */
declare const main: l.TypedObjectSchema<"sh.unset.card.links", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.links";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.links", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.links";
        title?: string
        /**
         * How readers arrange the links. Absent or unknown means list.
         */
         | undefined;
        layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
        items: Link[];
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.links";
        title?: string
        /**
         * How readers arrange the links. Absent or unknown means list.
         */
         | undefined;
        layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
        items: Link[];
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.links"
    /**
     * Heading shown above the links.
     */
     | undefined;
    title?: string
    /**
     * How readers arrange the links. Absent or unknown means list.
     */
     | undefined;
    layout?: ("list" | "carousel" | "grid" | l.UnknownString) | undefined;
    items: Link[];
}>;
/** One link. */
type Link = {
    $type?: 'sh.unset.card.links#link';
    /**
     * An http or https URL. Readers ignore any other scheme.
     */
    uri: l.UriString;
    /**
     * Text shown for the link. When present it is shown, even if the URL names an account; when absent, readers show the account or site name.
     */
    label?: string;
    /**
     * One line about the link.
     */
    description?: string;
    /**
     * A small square icon for the link, uploaded with it. Readers check and re-encode it, and show it no larger than an icon. Absent: the reader's own icon for a known site, or none.
     */
    icon?: l.BlobRef;
};
export type { Link };
/** One link. */
declare const link: l.TypedObjectSchema<"sh.unset.card.links#link", l.Validator<Link, Link>>;
export { link };
