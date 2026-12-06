import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.delivery";
type $nsid = typeof $nsid;
export { $nsid };
/** A notice awaiting delivery, kept in the sender's private space. The record key is reused for the recipient's sh.unset.graph.notice record, making retries idempotent. Remove only after delivery succeeds; local withdrawal does not wait for delivery. */
type Main = {
    $type: 'sh.unset.graph.delivery';
    /**
     * The recipient: the inbox's owner.
     */
    subject: l.DidString;
    /**
     * The queued friendship transition. This implementation emits friend-accepted, friend-ended, or friend-declined. Unknown and non-friend kinds are ignored and retained, never silently discarded.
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
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
    responseTo?: string;
};
export type { Main };
/** A notice awaiting delivery, kept in the sender's private space. The record key is reused for the recipient's sh.unset.graph.notice record, making retries idempotent. Remove only after delivery succeeds; local withdrawal does not wait for delivery. */
declare const main: l.RecordSchema<"tid", "sh.unset.graph.delivery", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.delivery";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.delivery", TValue>;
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
        peerRequestId?: string
        /**
         * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
         */
         | undefined;
        responseTo?: string | undefined;
        $type: "sh.unset.graph.delivery";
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
        peerRequestId?: string
        /**
         * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
         */
         | undefined;
        responseTo?: string | undefined;
        $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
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
    peerRequestId?: string
    /**
     * The original incoming request identity being answered. Persist the answer under this identity before applying grants or delivering the notice; requestId may instead be the canonical identity of crossing requests.
     */
     | undefined;
    responseTo?: string | undefined;
    $type: "sh.unset.graph.delivery";
}>;
