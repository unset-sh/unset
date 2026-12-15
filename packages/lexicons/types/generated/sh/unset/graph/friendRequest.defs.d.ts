import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.friendRequest";
type $nsid = typeof $nsid;
export { $nsid };
/** A request to become friends with the owner of an inbox, written by the requester into their own part of that owner's inbox space. Only the inbox owner can read it. The requester also keeps an sh.unset.graph.friend record with `state` pending in their own private space, so an acceptance can be matched to a request they really made. */
type Main = {
    $type: 'sh.unset.graph.friendRequest';
    /**
     * The account asked: the inbox's owner.
     */
    subject: l.DidString;
    /**
     * When the record was written.
     */
    createdAt: l.DatetimeString;
    /**
     * Identity chosen once for a friendship request; retries reuse it. When two identified requests cross and are explicitly accepted, their canonical accepted requestId is the lexicographically smaller identity. Answers retain the incoming request identity. Notices correlate the original pending request through peerRequestId when canonicalization changes its identity. Timestamps are a legacy fallback only when both sides omit requestId.
     */
    requestId?: string;
};
export type { Main };
/** A request to become friends with the owner of an inbox, written by the requester into their own part of that owner's inbox space. Only the inbox owner can read it. The requester also keeps an sh.unset.graph.friend record with `state` pending in their own private space, so an acceptance can be matched to a request they really made. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.graph.friendRequest", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.friendRequest";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.friendRequest", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        requestId?: string | undefined;
        $type: "sh.unset.graph.friendRequest";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        requestId?: string | undefined;
        $type: "sh.unset.graph.friendRequest";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.friendRequest";
}>;
