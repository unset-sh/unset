import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.card.embed";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: one video, song or pen from another site, played in a frame that site serves. Readers load the frame only from a site they know, and only as the viewer chose (always, on a click, or never); otherwise they show a link to the address. */
type Main = {
    $type?: 'sh.unset.card.embed';
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
    uri: l.UriString;
    /**
     * What the frame holds, shown before it loads and given to the frame as its accessible name. Absent means readers name the site.
     */
    title?: string;
};
export type { Main };
/** A card body: one video, song or pen from another site, played in a frame that site serves. Readers load the frame only from a site they know, and only as the viewer chose (always, on a click, or never); otherwise they show a link to the address. */
declare const main: l.TypedObjectSchema<"sh.unset.card.embed", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.embed";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.embed", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.embed";
        uri: l.UriString;
        title?: string | undefined;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.embed";
        uri: l.UriString;
        title?: string | undefined;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.embed"
    /**
     * The page on the other site, as its own share link gives it. An http or https URL; readers ignore any other scheme and show a plain link for a site or address they cannot frame.
     */
     | undefined;
    uri: l.UriString;
    title?: string | undefined;
}>;
