import { l } from '@atproto/lex-schema';
import * as EmbedDefs from '../embed/defs.defs.ts';
declare const $nsid = "sh.unset.card.article";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: one article or post published elsewhere, with what to show for it stored here. Readers never fetch the linked page. */
type Main = {
    $type?: 'sh.unset.card.article';
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
    uri: l.UriString;
    /**
     * The article's title.
     */
    title: string;
    /**
     * A line or two about the article.
     */
    description?: string;
    /**
     * A library image shown as the article's cover, with its alt text.
     */
    cover?: EmbedDefs.ImageRef;
    /**
     * When the article was published.
     */
    publishedAt?: l.DatetimeString;
};
export type { Main };
/** A card body: one article or post published elsewhere, with what to show for it stored here. Readers never fetch the linked page. */
declare const main: l.TypedObjectSchema<"sh.unset.card.article", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.article";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.article", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.article";
        uri: l.UriString;
        title: string;
        description?: string
        /**
         * A library image shown as the article's cover, with its alt text.
         */
         | undefined;
        cover?: EmbedDefs.ImageRef
        /**
         * When the article was published.
         */
         | undefined;
        publishedAt?: l.DatetimeString | undefined;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.article";
        uri: l.UriString;
        title: string;
        description?: string
        /**
         * A library image shown as the article's cover, with its alt text.
         */
         | undefined;
        cover?: EmbedDefs.ImageRef
        /**
         * When the article was published.
         */
         | undefined;
        publishedAt?: l.DatetimeString | undefined;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.article"
    /**
     * Where the article is. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    uri: l.UriString;
    title: string;
    description?: string
    /**
     * A library image shown as the article's cover, with its alt text.
     */
     | undefined;
    cover?: EmbedDefs.ImageRef
    /**
     * When the article was published.
     */
     | undefined;
    publishedAt?: l.DatetimeString | undefined;
}>;
