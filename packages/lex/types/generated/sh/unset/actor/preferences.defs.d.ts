import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.preferences";
type $nsid = typeof $nsid;
export { $nsid };
/** The account's choices that every app acting for it should honour. Kept in the account's private space. A field left out means its default. */
type Main = {
    $type: 'sh.unset.actor.preferences';
    /**
     * Who becomes a follower: `anyone` at once, or only after the account approves the request. Absent, or an unknown value, means approval.
     */
    follows?: 'anyone' | 'approval' | l.UnknownString;
    /**
     * Who may send a friend request, as chat.bsky.actor.declaration words who may start a chat. Absent means anyone; an unknown value means nobody.
     */
    friendRequests?: 'anyone' | 'followers' | 'nobody' | l.UnknownString;
    /**
     * Who apps may show the account's follower count to: everyone, its followers, its friends, the people it picked by hand from anyone on the network (sh.unset.space.chosen), or only the account. Absent, or an unknown value, means only-me.
     */
    followerCount?: 'public' | 'followers' | 'friends' | 'chosen' | 'only-me' | l.UnknownString;
    /**
     * Whether the account also puts a public copy of each follow in its repo, as app.bsky.graph.follow is, so other apps can show whom it follows. Absent means no: follows stay in the private space.
     */
    publicFollows?: boolean;
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
    publicFriends?: boolean;
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
    theme?: 'system' | 'light' | 'dark' | l.UnknownString;
    /**
     * Words hidden from what apps show the account, as app.bsky.actor.defs#mutedWord.
     */
    mutedWords?: MutedWord[];
    /**
     * When the record was last written.
     */
    updatedAt?: l.DatetimeString;
};
export type { Main };
/** The account's choices that every app acting for it should honour. Kept in the account's private space. A field left out means its default. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.actor.preferences", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.actor.preferences";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.actor.preferences", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
        friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
        followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
        publicFollows?: boolean
        /**
         * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
         */
         | undefined;
        publicFriends?: boolean
        /**
         * The account's appearance in unset.sh. Absent means dark.
         */
         | undefined;
        theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
        mutedWords?: MutedWord[]
        /**
         * When the record was last written.
         */
         | undefined;
        updatedAt?: l.DatetimeString | undefined;
        $type: "sh.unset.actor.preferences";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
        friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
        followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
        publicFollows?: boolean
        /**
         * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
         */
         | undefined;
        publicFriends?: boolean
        /**
         * The account's appearance in unset.sh. Absent means dark.
         */
         | undefined;
        theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
        mutedWords?: MutedWord[]
        /**
         * When the record was last written.
         */
         | undefined;
        updatedAt?: l.DatetimeString | undefined;
        $type: "sh.unset.actor.preferences";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    follows?: ("anyone" | "approval" | l.UnknownString) | undefined;
    friendRequests?: ("anyone" | "followers" | "nobody" | l.UnknownString) | undefined;
    followerCount?: ("public" | "followers" | "friends" | "chosen" | "only-me" | l.UnknownString) | undefined;
    publicFollows?: boolean
    /**
     * Whether the account also puts a public copy of each accepted friendship in its repo. Absent means no.
     */
     | undefined;
    publicFriends?: boolean
    /**
     * The account's appearance in unset.sh. Absent means dark.
     */
     | undefined;
    theme?: ("system" | "light" | "dark" | l.UnknownString) | undefined;
    mutedWords?: MutedWord[]
    /**
     * When the record was last written.
     */
     | undefined;
    updatedAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.preferences";
}>;
/** A word or phrase the account does not want to see. */
type MutedWord = {
    $type?: 'sh.unset.actor.preferences#mutedWord';
    /**
     * The word itself.
     */
    value: string;
    /**
     * When the mute ends. Absent means never.
     */
    expiresAt?: l.DatetimeString;
};
export type { MutedWord };
/** A word or phrase the account does not want to see. */
declare const mutedWord: l.TypedObjectSchema<"sh.unset.actor.preferences#mutedWord", l.Validator<MutedWord, MutedWord>>;
export { mutedWord };
