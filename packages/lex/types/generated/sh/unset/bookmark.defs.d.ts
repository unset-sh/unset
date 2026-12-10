import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.bookmark";
type $nsid = typeof $nsid;
export { $nsid };
/** Something the writer saved to find again. It holds exactly one of `subject`, any record's at:// address, or `place`, a place in a plugin's page. Kept in the writer's private space, so only the writer and the apps it allows see it; the owner of what was saved is never told. The record key is the lowercase base32 (RFC 4648, no padding) of the first 20 bytes of the SHA-256 of `subject`, or of `<plugin>#<href>` for a place, so there is at most one per subject or place. Readers show a page (sh.unset.actor.page) or card (sh.unset.card) as such, any other record as a plain link, and one they can no longer reach as gone. */
type Main = {
    $type: 'sh.unset.bookmark';
    /**
     * at:// address of what was saved, written with the DID: a page (`at://<did>/sh.unset.actor.page/self` is an account's main page or a community's Overview), a card (`at://<did>/sh.unset.card/<rkey>`) or any other record, such as a Bluesky post.
     */
    subject?: l.AtUriString;
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
    place?: Place;
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
    via?: string;
    /**
     * When it was saved.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** Something the writer saved to find again. It holds exactly one of `subject`, any record's at:// address, or `place`, a place in a plugin's page. Kept in the writer's private space, so only the writer and the apps it allows see it; the owner of what was saved is never told. The record key is the lowercase base32 (RFC 4648, no padding) of the first 20 bytes of the SHA-256 of `subject`, or of `<plugin>#<href>` for a place, so there is at most one per subject or place. Readers show a page (sh.unset.actor.page) or card (sh.unset.card) as such, any other record as a plain link, and one they can no longer reach as gone. */
declare const main: l.RecordSchema<"any", "sh.unset.bookmark", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.bookmark";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.bookmark", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject?: l.AtUriString
        /**
         * A place in a plugin's page, which opens with `href` as its location hash.
         */
         | undefined;
        place?: Place
        /**
         * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
         */
         | undefined;
        via?: string
        /**
         * When it was saved.
         */
         | undefined;
        $type: "sh.unset.bookmark";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject?: l.AtUriString
        /**
         * A place in a plugin's page, which opens with `href` as its location hash.
         */
         | undefined;
        place?: Place
        /**
         * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
         */
         | undefined;
        via?: string
        /**
         * When it was saved.
         */
         | undefined;
        $type: "sh.unset.bookmark";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject?: l.AtUriString
    /**
     * A place in a plugin's page, which opens with `href` as its location hash.
     */
     | undefined;
    place?: Place
    /**
     * The name of the plugin that saved it, as its manifest gives it. Left out when the writer saved it themselves.
     */
     | undefined;
    via?: string
    /**
     * When it was saved.
     */
     | undefined;
    $type: "sh.unset.bookmark";
}>;
type Place = {
    $type?: 'sh.unset.bookmark#place';
    /**
     * The plugin's name, as its manifest gives it.
     */
    plugin: string;
    /**
     * 1 to 200 of A-Z, a-z, 0-9 and -._~/?=&%, as sh.unset.plugin.notify's href.
     */
    href: string;
};
export type { Place };
declare const place: l.TypedObjectSchema<"sh.unset.bookmark#place", l.Validator<Place, Place>>;
export { place };
