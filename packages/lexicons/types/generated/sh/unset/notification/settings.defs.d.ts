import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.notification.settings";
type $nsid = typeof $nsid;
export { $nsid };
/** Which senders of notifications the account wants shown, and counted on the badge. Kept in the account's private space with its other preferences. A sender with no entry is shown and counted. Alerts about the account's own security are always shown, whatever an entry says. */
type Main = {
    $type: 'sh.unset.notification.settings';
    /**
     * One entry per sender the account changed. Readers keep the first entry for a sender and ignore the rest.
     */
    sources?: Source[];
    /**
     * When the record was last written.
     */
    updatedAt?: l.DatetimeString;
};
export type { Main };
/** Which senders of notifications the account wants shown, and counted on the badge. Kept in the account's private space with its other preferences. A sender with no entry is shown and counted. Alerts about the account's own security are always shown, whatever an entry says. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.notification.settings", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.notification.settings";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.notification.settings", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        updatedAt?: l.DatetimeString | undefined;
        sources?: Source[]
        /**
         * When the record was last written.
         */
         | undefined;
        $type: "sh.unset.notification.settings";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        updatedAt?: l.DatetimeString | undefined;
        sources?: Source[]
        /**
         * When the record was last written.
         */
         | undefined;
        $type: "sh.unset.notification.settings";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    updatedAt?: l.DatetimeString | undefined;
    sources?: Source[]
    /**
     * When the record was last written.
     */
     | undefined;
    $type: "sh.unset.notification.settings";
}>;
/** The account's choice for one sender. */
type Source = {
    $type?: 'sh.unset.notification.settings#source';
    /**
     * The sender: `people` (follows and friendships), `messages`, `communities` (every community the account is in, unless it has its own entry), `community:<did>` for one community by its group DID, or `plugin:<name>` for a plugin the account installed, by its manifest name.
     */
    source: 'people' | 'messages' | 'communities' | l.UnknownString;
    /**
     * Whether the sender's notifications are kept and listed. Absent means yes. A sender that is not shown is never told.
     */
    show?: boolean;
    /**
     * Whether the sender's notifications count on the badge. Absent means yes; listed notifications that do not count are still shown.
     */
    badge?: boolean;
};
export type { Source };
/** The account's choice for one sender. */
declare const source: l.TypedObjectSchema<"sh.unset.notification.settings#source", l.Validator<Source, Source>>;
export { source };
