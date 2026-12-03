import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.chat.keyBackup";
type $nsid = typeof $nsid;
export { $nsid };
/** The account's own copy of its chat message keys, kept in its private space (sh.unset.space.private) and replaced by each new copy. The file is encrypted in the account's browser: only its chat recovery key opens it, so neither the account's host nor unset.sh can read it. */
type Main = {
    $type: 'sh.unset.chat.keyBackup';
    /**
     * The encrypted keys, as the chat page writes them. 5 MiB is a stock PDS's upload limit.
     */
    backup: l.BlobRef;
    /**
     * The file's format, so a later one can be told apart.
     */
    version: 1;
    /**
     * How many message keys the file holds, so a browser holding fewer does not replace it.
     */
    keyCount?: number;
    /**
     * When the copy was made.
     */
    createdAt: l.DatetimeString;
};
export type { Main };
/** The account's own copy of its chat message keys, kept in its private space (sh.unset.space.private) and replaced by each new copy. The file is encrypted in the account's browser: only its chat recovery key opens it, so neither the account's host nor unset.sh can read it. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.chat.keyBackup", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.chat.keyBackup";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.chat.keyBackup", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        backup: l.BlobRef;
        version: 1;
        keyCount?: number
        /**
         * When the copy was made.
         */
         | undefined;
        $type: "sh.unset.chat.keyBackup";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt: l.DatetimeString;
        backup: l.BlobRef;
        version: 1;
        keyCount?: number
        /**
         * When the copy was made.
         */
         | undefined;
        $type: "sh.unset.chat.keyBackup";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt: l.DatetimeString;
    backup: l.BlobRef;
    version: 1;
    keyCount?: number
    /**
     * When the copy was made.
     */
     | undefined;
    $type: "sh.unset.chat.keyBackup";
}>;
