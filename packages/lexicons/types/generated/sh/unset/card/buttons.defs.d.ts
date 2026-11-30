import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.card.buttons";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: a short pitch with buttons. The first button is the main one. */
type Main = {
    $type?: 'sh.unset.card.buttons';
    /**
     * The pitch's heading.
     */
    heading?: string;
    /**
     * A few lines under the heading.
     */
    text?: string;
    /**
     * In display order. Readers skip kinds they do not know.
     */
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
};
export type { Main };
/** A card body: a short pitch with buttons. The first button is the main one. */
declare const main: l.TypedObjectSchema<"sh.unset.card.buttons", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.buttons";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.buttons", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.buttons";
        heading?: string
        /**
         * A few lines under the heading.
         */
         | undefined;
        text?: string
        /**
         * In display order. Readers skip kinds they do not know.
         */
         | undefined;
        buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.buttons";
        heading?: string
        /**
         * A few lines under the heading.
         */
         | undefined;
        text?: string
        /**
         * In display order. Readers skip kinds they do not know.
         */
         | undefined;
        buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.buttons"
    /**
     * The pitch's heading.
     */
     | undefined;
    heading?: string
    /**
     * A few lines under the heading.
     */
     | undefined;
    text?: string
    /**
     * In display order. Readers skip kinds they do not know.
     */
     | undefined;
    buttons: (l.$Typed<Email> | l.$Typed<Link> | l.Unknown$TypedObject)[];
}>;
/** Opens an email to a published address. */
type Email = {
    $type?: 'sh.unset.card.buttons#email';
    /**
     * An email address. Readers check that it is a single plain address before building a mailto link from it.
     */
    address: string;
};
export type { Email };
/** Opens an email to a published address. */
declare const email: l.TypedObjectSchema<"sh.unset.card.buttons#email", l.Validator<Email, Email>>;
export { email };
/** Opens a link. */
type Link = {
    $type?: 'sh.unset.card.buttons#link';
    /**
     * An http or https URL. Readers ignore any other scheme.
     */
    uri: l.UriString;
    /**
     * What the button is for; readers word it in the viewer's language. Absent or unknown means readers show the label.
     */
    preset?: 'book-call' | 'hire' | 'subscribe' | l.UnknownString;
    /**
     * Button text, used when the preset is absent or unknown. Without a label, readers show the link's site name.
     */
    label?: string;
};
export type { Link };
/** Opens a link. */
declare const link: l.TypedObjectSchema<"sh.unset.card.buttons#link", l.Validator<Link, Link>>;
export { link };
