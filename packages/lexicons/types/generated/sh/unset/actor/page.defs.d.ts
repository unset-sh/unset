import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.page";
type $nsid = typeof $nsid;
export { $nsid };
/** One page of an account on unset.sh: the cards it shows, in order, under the account's profile (sh.unset.actor.profile). The page under the record key self is the account's main page, shown at its profile's address. An account may hold other pages under other keys; readers show none of them until they know where it goes. Deleting self leaves the profile shown to everyone, with no cards. */
type Main = {
    $type: 'sh.unset.actor.page';
    /**
     * The cards shown on the page, in display order. Only the cards named here are shown: a card not named here is not shown on this page, a reference to a missing card is skipped, and a card named more than once is shown once, at its first place. A card may be named on more than one page.
     */
    cards?: CardRef[];
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
    visibility?: 'public' | 'signed-in' | 'owner-only' | l.UnknownString;
    /**
     * When the page was first created.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** One page of an account on unset.sh: the cards it shows, in order, under the account's profile (sh.unset.actor.profile). The page under the record key self is the account's main page, shown at its profile's address. An account may hold other pages under other keys; readers show none of them until they know where it goes. Deleting self leaves the profile shown to everyone, with no cards. */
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
        createdAt?: l.DatetimeString | undefined;
        cards?: CardRef[]
        /**
         * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
         */
         | undefined;
        visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
        $type: "sh.unset.actor.page";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        cards?: CardRef[]
        /**
         * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
         */
         | undefined;
        visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
        $type: "sh.unset.actor.page";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt?: l.DatetimeString | undefined;
    cards?: CardRef[]
    /**
     * Who apps should show this page to. Absent means public; an unknown value means owner-only. The main page's choice is the account's: readers apply it to the profile's details shown with the page and wherever they show the account. A request to apps, not access control: the records stay public.
     */
     | undefined;
    visibility?: ("public" | "signed-in" | "owner-only" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.page";
}>;
/** One place in the page order. */
type CardRef = {
    $type?: 'sh.unset.actor.page#cardRef';
    /**
     * at:// address of an sh.unset.actor.card record, written with the DID. Readers accept only a card record in this page's own repository, named by that DID, and skip any other entry (a handle-form address, another account, another kind of record).
     */
    uri: l.AtUriString;
};
export type { CardRef };
/** One place in the page order. */
declare const cardRef: l.TypedObjectSchema<"sh.unset.actor.page#cardRef", l.Validator<CardRef, CardRef>>;
export { cardRef };
