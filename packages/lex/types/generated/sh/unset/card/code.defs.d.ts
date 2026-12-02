import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.card.code";
type $nsid = typeof $nsid;
export { $nsid };
/** A card body: a code snippet, shown as text with a copy button. Readers never run it. */
type Main = {
    $type?: 'sh.unset.card.code';
    /**
     * Name shown above the code, such as headline.css.
     */
    fileName?: string;
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
    language?: string;
    /**
     * The code.
     */
    text: string;
};
export type { Main };
/** A card body: a code snippet, shown as text with a copy button. Readers never run it. */
declare const main: l.TypedObjectSchema<"sh.unset.card.code", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.card.code";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.card.code", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.code";
        fileName?: string
        /**
         * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
         */
         | undefined;
        language?: string
        /**
         * The code.
         */
         | undefined;
        text: string;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.card.code";
        fileName?: string
        /**
         * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
         */
         | undefined;
        language?: string
        /**
         * The code.
         */
         | undefined;
        text: string;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.card.code"
    /**
     * Name shown above the code, such as headline.css.
     */
     | undefined;
    fileName?: string
    /**
     * Lowercase name of the code's language for highlighting, such as css or typescript. Absent means readers guess from the file name; a name they do not know means no highlighting.
     */
     | undefined;
    language?: string
    /**
     * The code.
     */
     | undefined;
    text: string;
}>;
