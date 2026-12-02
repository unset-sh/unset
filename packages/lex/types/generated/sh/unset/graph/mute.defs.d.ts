import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.mute";
type $nsid = typeof $nsid;
export { $nsid };
/** The writer mutes another account: apps hide it from what they show the writer and nothing else changes. Kept in the writer's private space. The record key is the subject's DID, so there is at most one per account. */
type Main = {
    $type: 'sh.unset.graph.mute';
    /**
     * The account muted.
     */
    subject: l.DidString;
    /**
     * When the record was written.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** The writer mutes another account: apps hide it from what they show the writer and nothing else changes. Kept in the writer's private space. The record key is the subject's DID, so there is at most one per account. */
declare const main: l.RecordSchema<"any", "sh.unset.graph.mute", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.mute";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.mute", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        $type: "sh.unset.graph.mute";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        subject: l.DidString;
        $type: "sh.unset.graph.mute";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    subject: l.DidString;
    $type: "sh.unset.graph.mute";
}>;
