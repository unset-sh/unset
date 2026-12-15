import { l } from '@atproto/lex-schema';
declare const $nsid = "com.atproto.repo.strongRef";
type $nsid = typeof $nsid;
export { $nsid };
type Main = {
    $type?: 'com.atproto.repo.strongRef';
    cid: l.CidString;
    uri: l.AtUriString;
};
export type { Main };
declare const main: l.TypedObjectSchema<"com.atproto.repo.strongRef", l.Validator<Main, Main>>;
export { main };
declare const $type = "com.atproto.repo.strongRef";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"com.atproto.repo.strongRef", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "com.atproto.repo.strongRef";
        cid: l.CidString;
        uri: l.AtUriString;
    };
    (input: Omit<Main, "$type">): {
        $type: "com.atproto.repo.strongRef";
        cid: l.CidString;
        uri: l.AtUriString;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "com.atproto.repo.strongRef" | undefined;
    cid: l.CidString;
    uri: l.AtUriString;
}>;
