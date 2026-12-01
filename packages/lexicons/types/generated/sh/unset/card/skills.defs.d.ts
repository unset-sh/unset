import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.card.skills";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: short tags naming skills or topics. Readers may fold the ones that do not fit into a count. */
type Main = {
    $type?: 'sh.unset.card.skills';
    /**
     * The tags, in display order.
     */
    items: string[];
};
export type { Main };
/** A card body: short tags naming skills or topics. Readers may fold the ones that do not fit into a count. */
declare const main: l.TypedObjectSchema<"sh.unset.card.skills", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.skills";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.skills", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.skills";
        items: string[];
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.skills";
        items: string[];
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.skills"
    /**
     * The tags, in display order.
     */
     | undefined;
    items: string[];
}>;
