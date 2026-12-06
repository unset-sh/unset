import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.answer";
type $nsid = typeof $nsid;
export { $nsid };
/** The writer's answer to a follow or friend request someone left in its inbox, kept in the writer's private space so a request already answered is not shown again. The record key is `<kind>:<the requester's DID>`, so there is one answer per requester and kind; a request written after the answer is a new request. */
type Main = {
    $type: 'sh.unset.graph.answer';
    /**
     * The account that asked.
     */
    subject: l.DidString;
    /**
     * What it asked for.
     */
    kind: 'follow' | 'friend' | l.UnknownString;
    /**
     * The writer's answer. An unknown value is treated as denied.
     */
    answer: 'approved' | 'denied' | l.UnknownString;
    /**
     * When the writer answered.
     */
    createdAt: l.DatetimeString;
    /**
     * Identity chosen once for a friendship request; retries reuse it. When two identified requests cross and are explicitly accepted, their canonical accepted requestId is the lexicographically smaller identity. Answers retain the incoming request identity. Notices correlate the original pending request through peerRequestId when canonicalization changes its identity. Timestamps are a legacy fallback only when both sides omit requestId.
     */
    requestId?: string;
};
export type { Main };
/** The writer's answer to a follow or friend request someone left in its inbox, kept in the writer's private space so a request already answered is not shown again. The record key is `<kind>:<the requester's DID>`, so there is one answer per requester and kind; a request written after the answer is a new request. */
declare const main: l.RecordSchema<"any", "sh.unset.graph.answer", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.answer";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.answer", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        kind: "follow" | "friend" | l.UnknownString;
        answer: "approved" | "denied" | l.UnknownString;
        requestId?: string | undefined;
        $type: "sh.unset.graph.answer";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        kind: "follow" | "friend" | l.UnknownString;
        answer: "approved" | "denied" | l.UnknownString;
        requestId?: string | undefined;
        $type: "sh.unset.graph.answer";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow" | "friend" | l.UnknownString;
    answer: "approved" | "denied" | l.UnknownString;
    requestId?: string | undefined;
    $type: "sh.unset.graph.answer";
}>;
