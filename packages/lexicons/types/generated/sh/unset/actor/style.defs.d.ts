import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.actor.style";
type $nsid = typeof $nsid;
export { $nsid };
/** How an account's pages look, chosen by the account: an accent colour and a pairing of typefaces, each a name from a fixed list that readers map to their own checked colours and fonts. Never CSS: a reader draws only choices it knows. Public in the account's repo, so the look travels with the account to any app that honours it. Absent means each reader's default look. */
type Main = {
    $type: 'sh.unset.actor.style';
    /**
     * The colour of links, focus rings and the main button on the account's pages. Absent, or a value the reader does not know, means default.
     */
    accent?: 'default' | 'blue' | 'violet' | 'rose' | 'orange' | 'green' | l.UnknownString;
    /**
     * The typefaces of the account's pages, as a pairing for headings and text: default (the reader's own), editorial (serif headings, sans-serif text), classic (serif throughout), mono (monospaced headings) or system (the device's own typeface). Absent, or a value the reader does not know, means default.
     */
    typography?: 'default' | 'editorial' | 'classic' | 'mono' | 'system' | l.UnknownString;
    /**
     * When the account first chose a look.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** How an account's pages look, chosen by the account: an accent colour and a pairing of typefaces, each a name from a fixed list that readers map to their own checked colours and fonts. Never CSS: a reader draws only choices it knows. Public in the account's repo, so the look travels with the account to any app that honours it. Absent means each reader's default look. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.actor.style", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.actor.style";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.actor.style", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
        typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
        $type: "sh.unset.actor.style";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
        typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
        $type: "sh.unset.actor.style";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt?: l.DatetimeString | undefined;
    accent?: ("default" | "blue" | "violet" | "rose" | "orange" | "green" | l.UnknownString) | undefined;
    typography?: ("default" | "editorial" | "classic" | "mono" | "system" | l.UnknownString) | undefined;
    $type: "sh.unset.actor.style";
}>;
