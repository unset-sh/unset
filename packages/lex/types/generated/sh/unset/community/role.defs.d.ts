import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.community.role";
type $nsid = typeof $nsid;
export { $nsid };
/** A member's role, kept by the community's account in its member space (sh.unset.space.community) under the member's DID. A member with no role record is a plain member; someone not on the space's member list has no role, whatever record is left. One owner at a time: the founder, until ownership is transferred with the account's rotation key. */
type Main = {
    $type: 'sh.unset.community.role';
    /**
     * The member. Readers skip a record whose key is not this DID.
     */
    subject: l.DidString;
    /**
     * owner, then admin, then moderator, each holding what the ones after it hold. An unknown value counts as a plain member.
     */
    role: 'owner' | 'admin' | 'moderator' | l.UnknownString;
    /**
     * The member who gave the role, for the record. The community's account wrote it; this field is not proof.
     */
    assignedBy?: l.DidString;
    /**
     * When the role was given.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** A member's role, kept by the community's account in its member space (sh.unset.space.community) under the member's DID. A member with no role record is a plain member; someone not on the space's member list has no role, whatever record is left. One owner at a time: the founder, until ownership is transferred with the account's rotation key. */
declare const main: l.RecordSchema<"any", "sh.unset.community.role", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.community.role";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.community.role", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        role: "owner" | "admin" | "moderator" | l.UnknownString;
        assignedBy?: l.DidString
        /**
         * When the role was given.
         */
         | undefined;
        $type: "sh.unset.community.role";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        role: "owner" | "admin" | "moderator" | l.UnknownString;
        assignedBy?: l.DidString
        /**
         * When the role was given.
         */
         | undefined;
        $type: "sh.unset.community.role";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    role: "owner" | "admin" | "moderator" | l.UnknownString;
    assignedBy?: l.DidString
    /**
     * When the role was given.
     */
     | undefined;
    $type: "sh.unset.community.role";
}>;
