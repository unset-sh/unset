import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.follow";
type $nsid = typeof $nsid;
export { $nsid };
/** The writer follows another account. Kept in the writer's private space (sh.unset.space.private), where only the writer and the apps they allow can read it; a writer who wants their follows public may also put the same record in their public repo. Shaped like app.bsky.graph.follow. An account that approves its followers answers a request first (sh.unset.graph.followRequest); until then the writer's follow is pending. The record key is the subject's DID, so there is at most one per account. */
type Main = {
    $type: 'sh.unset.graph.follow';
    /**
     * The account followed.
     */
    subject: l.DidString;
    /**
     * `pending`: the writer asked and the account has not answered yet. `accepted`: the writer follows. Absent means accepted, as a follow copied from app.bsky.graph.follow is; an unknown value is treated as pending.
     */
    state?: 'pending' | 'accepted' | l.UnknownString;
    /**
     * When the record was written.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** The writer follows another account. Kept in the writer's private space (sh.unset.space.private), where only the writer and the apps they allow can read it; a writer who wants their follows public may also put the same record in their public repo. Shaped like app.bsky.graph.follow. An account that approves its followers answers a request first (sh.unset.graph.followRequest); until then the writer's follow is pending. The record key is the subject's DID, so there is at most one per account. */
declare const main: l.RecordSchema<"any", "sh.unset.graph.follow", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.follow";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.follow", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        state?: ("pending" | "accepted" | l.UnknownString) | undefined;
        $type: "sh.unset.graph.follow";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        state?: ("pending" | "accepted" | l.UnknownString) | undefined;
        $type: "sh.unset.graph.follow";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    state?: ("pending" | "accepted" | l.UnknownString) | undefined;
    $type: "sh.unset.graph.follow";
}>;
