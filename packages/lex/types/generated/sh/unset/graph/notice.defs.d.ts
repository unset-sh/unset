import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.notice";
type $nsid = typeof $nsid;
export { $nsid };
/** A notice about a relationship, written by the sender into their own part of the recipient's inbox space so the recipient's side can catch up: a request accepted, or a relationship ended. Only the recipient can read it. A notice that matches nothing the recipient expects (an acceptance of a request they never sent) is ignored. */
type Main = {
    $type: 'sh.unset.graph.notice';
    /**
     * The recipient: the inbox's owner.
     */
    subject: l.DidString;
    /**
     * What happened. An unknown value is ignored. `friend-declined` lets the sender's side drop a friend request that was turned down; an app shows the request as never sent, not as refused.
     */
    kind: 'follow-accepted' | 'follow-ended' | 'friend-accepted' | 'friend-ended' | 'follower-removed' | 'friend-declined' | l.UnknownString;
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
/** A notice about a relationship, written by the sender into their own part of the recipient's inbox space so the recipient's side can catch up: a request accepted, or a relationship ended. Only the recipient can read it. A notice that matches nothing the recipient expects (an acceptance of a request they never sent) is ignored. */
declare const main: l.RecordSchema<"tid", "sh.unset.graph.notice", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.notice";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.notice", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
        requestId?: string
        /**
         * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
         */
         | undefined;
        peerRequestId?: string | undefined;
        $type: "sh.unset.graph.notice";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
        requestId?: string
        /**
         * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
         */
         | undefined;
        peerRequestId?: string | undefined;
        $type: "sh.unset.graph.notice";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    kind: "follow-accepted" | "follow-ended" | "friend-accepted" | "friend-ended" | "follower-removed" | "friend-declined" | l.UnknownString;
    requestId?: string
    /**
     * The peer's original pending request identity. Correlates a notice with that exact request when requestId is the canonical identity selected from crossing requests; it must not match an unrelated or newer attempt.
     */
     | undefined;
    peerRequestId?: string | undefined;
    $type: "sh.unset.graph.notice";
}>;
