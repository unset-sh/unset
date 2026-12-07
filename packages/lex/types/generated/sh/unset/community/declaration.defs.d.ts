import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.community.declaration";
type $nsid = typeof $nsid;
export { $nsid };
/** Marks an account as a community and says where its members are. The account's DID is the community's identity, held by its host and recoverable by its founder's rotation key; its sh.unset.actor.profile is the community's header. Readers treat an account with this record as a community and every one of its sh.unset.actor.page records as one of its pages. */
type Main = {
    $type: 'sh.unset.community.declaration';
    /**
     * 1. Readers refuse a version they do not know.
     */
    version: number;
    /**
     * The member space, at:space/<this account's DID>/sh.unset.space.community/main. Readers refuse any other address.
     */
    space: string;
    /**
     * When the community was founded.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** Marks an account as a community and says where its members are. The account's DID is the community's identity, held by its host and recoverable by its founder's rotation key; its sh.unset.actor.profile is the community's header. Readers treat an account with this record as a community and every one of its sh.unset.actor.page records as one of its pages. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.community.declaration", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.community.declaration";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.community.declaration", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        space: string;
        version: number;
        $type: "sh.unset.community.declaration";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        space: string;
        version: number;
        $type: "sh.unset.community.declaration";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    space: string;
    version: number;
    $type: "sh.unset.community.declaration";
}>;
