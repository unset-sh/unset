import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.profile";
type $nsid = typeof $nsid;
export { $nsid };
/** Who an account is on unset.sh: the name, picture and details shown at the top of its pages. One per account; its presence means the account uses unset.sh, and deleting it removes the account's pages from readers. The cards shown are in sh.unset.page. */
type Main = {
    $type: 'sh.unset.profile';
    /**
     * Name shown at the top of the page. Absent means readers show the handle.
     */
    displayName?: string;
    /**
     * One line shown under the name.
     */
    headline?: string;
    /**
     * Profile picture. Readers crop it to a square.
     */
    avatar?: l.BlobRef;
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
    avatarShape?: 'round' | 'rounded-square' | l.UnknownString;
    /**
     * A place, as free text the member writes. Not a precise location.
     */
    location?: string;
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
    website?: l.UriString;
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
    listed?: boolean;
    /**
     * When the profile was first created.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** Who an account is on unset.sh: the name, picture and details shown at the top of its pages. One per account; its presence means the account uses unset.sh, and deleting it removes the account's pages from readers. The cards shown are in sh.unset.page. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.profile", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.profile";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.profile", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        displayName?: string
        /**
         * One line shown under the name.
         */
         | undefined;
        headline?: string
        /**
         * Profile picture. Readers crop it to a square.
         */
         | undefined;
        avatar?: l.BlobRef
        /**
         * How readers crop the avatar. Absent or unknown means round.
         */
         | undefined;
        avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
        location?: string
        /**
         * The member's website. An http or https URL; readers ignore any other scheme.
         */
         | undefined;
        website?: l.UriString
        /**
         * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
         */
         | undefined;
        listed?: boolean
        /**
         * When the profile was first created.
         */
         | undefined;
        createdAt?: l.DatetimeString | undefined;
        $type: "sh.unset.profile";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        displayName?: string
        /**
         * One line shown under the name.
         */
         | undefined;
        headline?: string
        /**
         * Profile picture. Readers crop it to a square.
         */
         | undefined;
        avatar?: l.BlobRef
        /**
         * How readers crop the avatar. Absent or unknown means round.
         */
         | undefined;
        avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
        location?: string
        /**
         * The member's website. An http or https URL; readers ignore any other scheme.
         */
         | undefined;
        website?: l.UriString
        /**
         * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
         */
         | undefined;
        listed?: boolean
        /**
         * When the profile was first created.
         */
         | undefined;
        createdAt?: l.DatetimeString | undefined;
        $type: "sh.unset.profile";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    displayName?: string
    /**
     * One line shown under the name.
     */
     | undefined;
    headline?: string
    /**
     * Profile picture. Readers crop it to a square.
     */
     | undefined;
    avatar?: l.BlobRef
    /**
     * How readers crop the avatar. Absent or unknown means round.
     */
     | undefined;
    avatarShape?: ("round" | "rounded-square" | l.UnknownString) | undefined;
    location?: string
    /**
     * The member's website. An http or https URL; readers ignore any other scheme.
     */
     | undefined;
    website?: l.UriString
    /**
     * True asks directories to list the account. Absent or false means not listed; its pages are still reachable at their addresses.
     */
     | undefined;
    listed?: boolean
    /**
     * When the profile was first created.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.profile";
}>;
