import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.bookmark";
type $nsid = typeof $nsid;
export { $nsid };
/** Something the writer saved to find again: a page (sh.unset.actor.page, an account's or a community's) or a card (sh.unset.card). Kept in the writer's private space, so only the writer and the apps it allows see it; the owner of what was saved is never told. The record key is the lowercase base32 (RFC 4648, no padding) of the first 20 bytes of the SHA-256 of `subject`, so there is at most one per subject. Readers skip a subject whose kind they do not know, and show one they can no longer reach as gone. */
type Main = {
    $type: 'sh.unset.bookmark';
    /**
     * at:// address of what was saved, written with the DID: a page (`at://<did>/sh.unset.actor.page/self` is an account's main page or a community's Overview) or a card (`at://<did>/sh.unset.card/<rkey>`).
     */
    subject: l.AtUriString;
    /**
     * When it was saved.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** Something the writer saved to find again: a page (sh.unset.actor.page, an account's or a community's) or a card (sh.unset.card). Kept in the writer's private space, so only the writer and the apps it allows see it; the owner of what was saved is never told. The record key is the lowercase base32 (RFC 4648, no padding) of the first 20 bytes of the SHA-256 of `subject`, so there is at most one per subject. Readers skip a subject whose kind they do not know, and show one they can no longer reach as gone. */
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
        subject: l.AtUriString;
        $type: "sh.unset.bookmark";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.AtUriString;
        $type: "sh.unset.bookmark";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.AtUriString;
    $type: "sh.unset.bookmark";
}>;
