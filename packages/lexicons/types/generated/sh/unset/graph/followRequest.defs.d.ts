import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.followRequest";
type $nsid = typeof $nsid;
export { $nsid };
/** Earlier versions asked to follow; a follow now needs no answer, and a request found in an inbox is approved. A request to follow the owner of an inbox, written by the requester into their own part of that owner's inbox space (sh.unset.space.inbox). Only the inbox owner can read it. One per requester and inbox: writing it again replaces it, and deleting it withdraws the request. */
type Main = {
    $type: 'sh.unset.graph.followRequest';
    /**
     * The account asked: the inbox's owner.
     */
    subject: l.DidString;
    /**
     * When the record was written.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** Earlier versions asked to follow; a follow now needs no answer, and a request found in an inbox is approved. A request to follow the owner of an inbox, written by the requester into their own part of that owner's inbox space (sh.unset.space.inbox). Only the inbox owner can read it. One per requester and inbox: writing it again replaces it, and deleting it withdraws the request. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.graph.followRequest", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.followRequest";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.followRequest", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        $type: "sh.unset.graph.followRequest";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        $type: "sh.unset.graph.followRequest";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.followRequest";
}>;
