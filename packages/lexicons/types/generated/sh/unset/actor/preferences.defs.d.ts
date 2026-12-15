import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.preferences";
type $nsid = typeof $nsid;
export { $nsid };
/** The account's choices that every app acting for it should honour. Kept in the account's private space. A field left out means its default. */
type Main = {
    $type: 'sh.unset.actor.preferences';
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
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
    searchCategory?: 'web' | 'images' | 'videos' | 'news' | 'map' | 'music' | 'it' | 'science' | 'files' | 'social media' | 'other' | l.UnknownString;
    /**
     * The default search language tag, or default to use the search instance language. Absent or malformed means default; an unavailable language requires the member to choose another.
     */
    searchLanguage?: string;
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
    searchFreshness?: 'anytime' | 'day' | 'week' | 'month' | 'year' | l.UnknownString;
    /**
     * Default search filtering: 0 off, 1 moderate, 2 strict. Absent means 1. Readers treat an invalid present value as 2 rather than weakening filtering. Explicit request options override this preference.
     */
    searchSafeSearch?: number;
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
    searchEnabledEngines?: string[];
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
    externalContent?: 'never' | 'click' | 'always' | l.UnknownString;
    /**
     * Canonical search engine names disabled from the search instance's defaults. Absent or empty adds no overrides. A disabled name takes precedence over the same name in searchEnabledEngines.
     */
    searchDisabledEngines?: string[];
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
    sensitivePictures?: SensitivePictures;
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
        updatedAt?: l.DatetimeString
        /**
         * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
         */
         | undefined;
        searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
        searchLanguage?: string
        /**
         * The default search time range. Absent or unknown means anytime. Engine support varies.
         */
         | undefined;
        searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
        searchSafeSearch?: number
        /**
         * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
         */
         | undefined;
        searchEnabledEngines?: string[]
        /**
         * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
         */
         | undefined;
        externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
        searchDisabledEngines?: string[]
        /**
         * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
         */
         | undefined;
        sensitivePictures?: SensitivePictures | undefined;
        $type: "sh.unset.actor.preferences";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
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
        updatedAt?: l.DatetimeString
        /**
         * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
         */
         | undefined;
        searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
        searchLanguage?: string
        /**
         * The default search time range. Absent or unknown means anytime. Engine support varies.
         */
         | undefined;
        searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
        searchSafeSearch?: number
        /**
         * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
         */
         | undefined;
        searchEnabledEngines?: string[]
        /**
         * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
         */
         | undefined;
        externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
        searchDisabledEngines?: string[]
        /**
         * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
         */
         | undefined;
        sensitivePictures?: SensitivePictures | undefined;
        $type: "sh.unset.actor.preferences";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
    $type: "sh.unset.actor.preferences";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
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
    updatedAt?: l.DatetimeString
    /**
     * The default search category. Absent or unknown means web. Availability depends on the configured search instance.
     */
     | undefined;
    searchCategory?: ("web" | "images" | "videos" | "news" | "map" | "music" | "it" | "science" | "files" | "social media" | "other" | l.UnknownString) | undefined;
    searchLanguage?: string
    /**
     * The default search time range. Absent or unknown means anytime. Engine support varies.
     */
     | undefined;
    searchFreshness?: ("anytime" | "day" | "week" | "month" | "year" | l.UnknownString) | undefined;
    searchSafeSearch?: number
    /**
     * Canonical search engine names enabled in addition to the search instance's defaults. Absent or empty adds no overrides. Only engines available from the instance may be selected. A name also listed in searchDisabledEngines remains disabled.
     */
     | undefined;
    searchEnabledEngines?: string[]
    /**
     * Whether apps load content served by other sites, such as pictures in search results or a video player from another site: never, only after the account asks for it each time, or always. Loading it tells that site the account's address. Absent, or an unknown value, means click. Content an app serves itself, including through its own proxy, is not covered.
     */
     | undefined;
    externalContent?: ("never" | "click" | "always" | l.UnknownString) | undefined;
    searchDisabledEngines?: string[]
    /**
     * What apps do with a picture carrying one of the self-labels other apps already know (com.atproto.label.defs#selfLabels): show it, blur it behind a button, or leave it out. Absent means blur for every label.
     */
     | undefined;
    sensitivePictures?: SensitivePictures | undefined;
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
/** The account's choice for each label a picture may carry. */
type SensitivePictures = {
    $type?: 'sh.unset.actor.preferences#sensitivePictures';
    /**
     * For pictures labelled nudity. Absent, or an unknown value, means blur.
     */
    nudity?: 'show' | 'blur' | 'hide' | l.UnknownString;
    /**
     * For pictures labelled sexual. Absent, or an unknown value, means blur.
     */
    sexual?: 'show' | 'blur' | 'hide' | l.UnknownString;
    /**
     * For pictures labelled porn. Absent, or an unknown value, means blur.
     */
    porn?: 'show' | 'blur' | 'hide' | l.UnknownString;
    /**
     * For pictures labelled graphic-media. Absent, or an unknown value, means blur.
     */
    graphicMedia?: 'show' | 'blur' | 'hide' | l.UnknownString;
};
export type { SensitivePictures };
/** The account's choice for each label a picture may carry. */
declare const sensitivePictures: l.TypedObjectSchema<"sh.unset.actor.preferences#sensitivePictures", l.Validator<SensitivePictures, SensitivePictures>>;
export { sensitivePictures };
