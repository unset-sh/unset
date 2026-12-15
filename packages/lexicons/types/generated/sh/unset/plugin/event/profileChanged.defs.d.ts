import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.event.profileChanged";
type $nsid = typeof $nsid;
export { $nsid };
type Main = {
    $type?: 'sh.unset.plugin.event.profileChanged';
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
    at: l.DatetimeString;
};
export type { Main };
declare const main: l.TypedObjectSchema<"sh.unset.plugin.event.profileChanged", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.plugin.event.profileChanged";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.plugin.event.profileChanged", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.plugin.event.profileChanged";
        at: l.DatetimeString;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.plugin.event.profileChanged";
        at: l.DatetimeString;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.plugin.event.profileChanged"
    /**
     * When the change was saved. A run that did not finish may be retried, so the same change can arrive more than once.
     */
     | undefined;
    at: l.DatetimeString;
}>;
