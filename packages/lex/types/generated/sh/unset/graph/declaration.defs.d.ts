import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.graph.declaration";
type $nsid = typeof $nsid;
export { $nsid };
/** Public declaration that this account accepts the friendship protocol, independent of application registration. Written only after the private inbox exists. Does not publish any relationships. */
type Main = {
    $type: 'sh.unset.graph.declaration';
    /**
     * Protocol version. Version 1 uses request identities and replay-safe notices. Readers must explicitly support the declared version.
     */
    version: number;
    /**
     * The declaring account's at:space/<DID>/sh.unset.space.inbox/self address. The authority must match the public record author.
     */
    inbox: l.UriString;
};
export type { Main };
/** Public declaration that this account accepts the friendship protocol, independent of application registration. Written only after the private inbox exists. Does not publish any relationships. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.graph.declaration", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.graph.declaration";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.graph.declaration", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        version: number;
        inbox: l.UriString;
        $type: "sh.unset.graph.declaration";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        version: number;
        inbox: l.UriString;
        $type: "sh.unset.graph.declaration";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    version: number;
    inbox: l.UriString;
    $type: "sh.unset.graph.declaration";
}>;
