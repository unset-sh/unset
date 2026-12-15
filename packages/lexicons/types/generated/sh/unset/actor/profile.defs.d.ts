import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.profile";
type $nsid = typeof $nsid;
export { $nsid };
/** Who an account is on unset.sh: the name, picture and description shown at the top of its pages. One per account; its presence means the account uses unset.sh, and deleting it removes the account's pages from readers. How the profile looks is not part of it. The cards shown are in sh.unset.actor.page. */
type Main = {
    $type: 'sh.unset.actor.profile';
    /**
     * Name shown at the top of the page. Absent means readers show the handle.
     */
    displayName?: string;
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
    avatar?: l.BlobRef;
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
    generatedAvatar?: GeneratedAvatar;
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
    description?: string;
    /**
     * When the profile was first created.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** Who an account is on unset.sh: the name, picture and description shown at the top of its pages. One per account; its presence means the account uses unset.sh, and deleting it removes the account's pages from readers. How the profile looks is not part of it. The cards shown are in sh.unset.actor.page. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.actor.profile", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.actor.profile";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.actor.profile", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        displayName?: string
        /**
         * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
         */
         | undefined;
        avatar?: l.BlobRef
        /**
         * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
         */
         | undefined;
        generatedAvatar?: GeneratedAvatar
        /**
         * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
         */
         | undefined;
        description?: string
        /**
         * When the profile was first created.
         */
         | undefined;
        $type: "sh.unset.actor.profile";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        displayName?: string
        /**
         * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
         */
         | undefined;
        avatar?: l.BlobRef
        /**
         * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
         */
         | undefined;
        generatedAvatar?: GeneratedAvatar
        /**
         * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
         */
         | undefined;
        description?: string
        /**
         * When the profile was first created.
         */
         | undefined;
        $type: "sh.unset.actor.profile";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt?: l.DatetimeString | undefined;
    displayName?: string
    /**
     * Profile picture. Readers never hand it to a browser without checking its type and re-encoding it; the declared type may be wrong. When it is not generatedAvatar's dark circle, it is a picture the account chose, and readers show it in every frame, round or square, in place of the generated avatar.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * The account's generated avatar, drawn from its DID, in both shapes and both themes. unset.sh writes it when the profile is created and puts the dark circle in avatar too, for readers that know only that field.
     */
     | undefined;
    generatedAvatar?: GeneratedAvatar
    /**
     * A few lines about the account, as plain text. Line breaks are kept; nothing else in it is formatted or turned into a link.
     */
     | undefined;
    description?: string
    /**
     * When the profile was first created.
     */
     | undefined;
    $type: "sh.unset.actor.profile";
}>;
/** One generated avatar as four square PNG pictures. A reader picks the shape its frame has and the theme it shows. */
type GeneratedAvatar = {
    $type?: 'sh.unset.actor.profile#generatedAvatar';
    /**
     * How the pictures were drawn from the DID. The same scheme and DID always give the same pictures.
     */
    scheme: 'ascii-framed-v1' | l.UnknownString;
    /**
     * The circle on the dark theme's ground; outside the circle is transparent.
     */
    circleDark: l.BlobRef;
    /**
     * The circle on the light theme's ground; outside the circle is transparent.
     */
    circleLight: l.BlobRef;
    /**
     * The framed square on the dark theme's ground.
     */
    squareDark: l.BlobRef;
    /**
     * The framed square on the light theme's ground.
     */
    squareLight: l.BlobRef;
};
export type { GeneratedAvatar };
/** One generated avatar as four square PNG pictures. A reader picks the shape its frame has and the theme it shows. */
declare const generatedAvatar: l.TypedObjectSchema<"sh.unset.actor.profile#generatedAvatar", l.Validator<GeneratedAvatar, GeneratedAvatar>>;
export { generatedAvatar };
