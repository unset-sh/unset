import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.friend";
type $nsid = typeof $nsid;
export { $nsid };
/** The writer's side of a friendship, kept in the writer's private space. Each friend keeps their own record on their own PDS; a friendship holds while both do. `pending` is a request the writer sent and is waiting on. The record key is the subject's DID, so there is at most one per account. */
type Main = {
    $type: 'sh.unset.graph.friend';
    /**
     * The other account.
     */
    subject: l.DidString;
    /**
     * `pending`: waiting on the recipient. `accepted`: both agreed. `ended`: a local tombstone that prevents delayed notices from restoring access while delivery is retried. An unknown value is treated as pending.
     */
    state: 'pending' | 'accepted' | 'ended' | l.UnknownString;
    /**
     * When the record was written.
     */
    createdAt: l.DatetimeString;
    /**
     * Identity chosen once for a friendship request; retries reuse it. When two identified requests cross and are explicitly accepted, their canonical accepted requestId is the lexicographically smaller identity. Answers retain the incoming request identity. Notices correlate the original pending request through peerRequestId when canonicalization changes its identity. Timestamps are a legacy fallback only when both sides omit requestId.
     */
    requestId?: string;
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
    peerRequestId?: string;
};
export type { Main };
/** The writer's side of a friendship, kept in the writer's private space. Each friend keeps their own record on their own PDS; a friendship holds while both do. `pending` is a request the writer sent and is waiting on. The record key is the subject's DID, so there is at most one per account. */
declare const main: l.RecordSchema<"any", "sh.unset.graph.friend", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.friend";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.friend", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        requestId?: string
        /**
         * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
         */
         | undefined;
        peerRequestId?: string | undefined;
        state: "pending" | "accepted" | "ended" | l.UnknownString;
        $type: "sh.unset.graph.friend";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        requestId?: string
        /**
         * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
         */
         | undefined;
        peerRequestId?: string | undefined;
        state: "pending" | "accepted" | "ended" | l.UnknownString;
        $type: "sh.unset.graph.friend";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    state: "pending" | "accepted" | "ended" | l.UnknownString;
    $type: "sh.unset.graph.friend";
}>;
