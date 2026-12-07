import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.page";
type $nsid = typeof $nsid;
export { $nsid };
/** One page of an account on unset.sh: the cards it shows, in order, under the account's profile (sh.unset.actor.profile). The page under the record key self is the account's main page, shown at its profile's address. An account may hold other pages under other keys; readers show none of them until they know where it goes, except in a community (an account with sh.unset.community.declaration), where every page is one of its pages: self is its Overview, the others its named pages, in the order of `position`. A community's page in its repo is public; one in its member space (sh.unset.space.community) is for members. Deleting self leaves the profile shown to everyone, with no cards. */
type Main = {
    $type: 'sh.unset.actor.page';
    /**
     * The cards shown on the page, in reading order; each entry's layout places it on the page's grid. Writers should list the cards in the order the grid shows them, top row first and then left to right, so the reading order and the grid agree. Only the cards named here are shown: a card not named here is not shown on this page, a reference to a missing card is skipped, and a card named more than once is shown once, at its first place. A card may be named on more than one page.
     */
    cards?: CardRef[];
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
    title?: string;
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
    position?: number;
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
    visibility?: 'public' | 'followers' | 'friends' | 'chosen' | 'only-me' | 'signed-in' | 'owner-only' | l.UnknownString;
    /**
     * When the page was first created.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** One page of an account on unset.sh: the cards it shows, in order, under the account's profile (sh.unset.actor.profile). The page under the record key self is the account's main page, shown at its profile's address. An account may hold other pages under other keys; readers show none of them until they know where it goes, except in a community (an account with sh.unset.community.declaration), where every page is one of its pages: self is its Overview, the others its named pages, in the order of `position`. A community's page in its repo is public; one in its member space (sh.unset.space.community) is for members. Deleting self leaves the profile shown to everyone, with no cards. */
declare const main: l.RecordSchema<"any", "sh.unset.actor.page", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.actor.page";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.actor.page", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        cards?: CardRef[]
        /**
         * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
         */
         | undefined;
        visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
        title?: string
        /**
         * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
         */
         | undefined;
        position?: number
        /**
         * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
         */
         | undefined;
        createdAt?: l.DatetimeString | undefined;
        $type: "sh.unset.actor.page";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        cards?: CardRef[]
        /**
         * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
         */
         | undefined;
        visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
        title?: string
        /**
         * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
         */
         | undefined;
        position?: number
        /**
         * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
         */
         | undefined;
        createdAt?: l.DatetimeString | undefined;
        $type: "sh.unset.actor.page";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    cards?: CardRef[]
    /**
     * The page's name in a community's navigation. Readers name a community page without one by its record key; an account's main page is not named.
     */
     | undefined;
    visibility?: ("public" | "followers" | "friends" | "chosen" | "only-me" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    title?: string
    /**
     * Where a community's page sits in its navigation: lower first, then by record key. The Overview (self) always comes first.
     */
     | undefined;
    position?: number
    /**
     * Who apps should show this page to: everyone, the account's followers, its friends, the people it picked by hand (`chosen`, from anyone on the network), or only the account (`only-me`). `signed-in` and `owner-only` are earlier values; `owner-only` means the same as `only-me`. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. For what is in the account's repo this is a request to apps, not access control: repo records are public. A card whose own level is narrower than public is not kept in the repo: its source copy is in the account's private space and readable copies are in the matching audience spaces (sh.unset.space.followers, friends, chosen), whose hosts admit only their members. Narrowing a card writes the protected copy before deleting the public record, so a failure part way can leave both until it is retried; copies others already took from the repo are not withdrawn. Deleting the page record removes the page, and a missing page is public with no cards.
     */
     | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.page";
}>;
/** One place in the page order, and where the card sits on the page's grid. */
type CardRef = {
    $type?: 'sh.unset.actor.page#cardRef';
    /**
     * at:// address of an sh.unset.card record, written with the DID. Readers accept only a card record in this page's own repository, named by that DID, and skip any other entry (a handle-form address, another account, another kind of record).
     */
    uri: l.AtUriString;
    /**
     * Where the card sits on the page's grid. A layout hint: other apps may ignore it and lay the cards out their own way. Absent, or a card that overlaps one placed before it, means readers place the card in the next free full-width row, in reading order.
     */
    layout?: GridPlace;
    /**
     * Who this card is shown to, within the page's own visibility: readers show it only to viewers both allow, so the stricter one wins. Absent means the same as the page; an unknown value means owner-only.
     */
    visibility?: 'public' | 'followers' | 'friends' | 'chosen' | 'only-me' | 'signed-in' | 'owner-only' | l.UnknownString;
};
export type { CardRef };
/** One place in the page order, and where the card sits on the page's grid. */
declare const cardRef: l.TypedObjectSchema<"sh.unset.actor.page#cardRef", l.Validator<CardRef, CardRef>>;
export { cardRef };
/** A card's cell on the page's grid, as laid out 5 columns wide. Readers clamp a card that runs past the last column or is taller than they draw, and on narrower screens lay the cards out their own way, in the order of cards. Rows are as tall as readers choose. How large each kind of card may be is the app's rule, not the record's. */
type GridPlace = {
    $type?: 'sh.unset.actor.page#gridPlace';
    /**
     * The first column the card covers, counted from 0 at the left.
     */
    x: number;
    /**
     * The first row the card covers, counted from 0 at the top.
     */
    y: number;
    /**
     * How many columns the card covers.
     */
    w: number;
    /**
     * How many rows the card covers.
     */
    h: number;
};
export type { GridPlace };
/** A card's cell on the page's grid, as laid out 5 columns wide. Readers clamp a card that runs past the last column or is taller than they draw, and on narrower screens lay the cards out their own way, in the order of cards. Rows are as tall as readers choose. How large each kind of card may be is the app's rule, not the record's. */
declare const gridPlace: l.TypedObjectSchema<"sh.unset.actor.page#gridPlace", l.Validator<GridPlace, GridPlace>>;
export { gridPlace };
