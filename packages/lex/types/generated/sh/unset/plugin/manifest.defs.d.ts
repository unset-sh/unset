import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.plugin.manifest";
type $nsid = typeof $nsid;
export { $nsid };
type Main = {
    $type?: 'sh.unset.plugin.manifest';
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
    name: string;
    /**
     * The package's exact version, MAJOR.MINOR.PATCH.
     */
    version: string;
    /**
     * The DID of the plugin's author.
     */
    author: l.DidString;
    /**
     * The Core versions the plugin runs on, as a semver range such as '^2.0.0'.
     */
    core: string;
    /**
     * The name members see.
     */
    title: string;
    /**
     * What the plugin does, in a sentence or two.
     */
    description: string;
    /**
     * The Core operations, by lexicon NSID, the plugin may ask its member to grant. Any other is refused unasked.
     */
    operations: l.NsidString[];
    /**
     * The backend's entry file, one bundled ES module, relative to the package root.
     */
    backend: string;
    /**
     * The plugin's page, an HTML file relative to the package root.
     */
    ui: string;
};
export type { Main };
declare const main: l.TypedObjectSchema<"sh.unset.plugin.manifest", l.Validator<Main, Main>>;
export { main };
declare const $type = "sh.unset.plugin.manifest";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends Record<string, unknown>>(value: TValue) => value is l.MaybeTypedObject<"sh.unset.plugin.manifest", TValue>;
export declare const $build: {
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.plugin.manifest";
        name: string;
        version: string;
        author: l.DidString;
        core: string;
        title: string;
        description: string;
        operations: l.NsidString[];
        backend: string;
        ui: string;
    };
    (input: Omit<Main, "$type">): {
        $type: "sh.unset.plugin.manifest";
        name: string;
        version: string;
        author: l.DidString;
        core: string;
        title: string;
        description: string;
        operations: l.NsidString[];
        backend: string;
        ui: string;
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    $type?: "sh.unset.plugin.manifest"
    /**
     * The plugin's name, unique on an Unset instance: 2 to 40 of a-z, 0-9 and '-', starting with a letter.
     */
     | undefined;
    name: string;
    version: string;
    author: l.DidString;
    core: string;
    title: string;
    description: string;
    operations: l.NsidString[];
    backend: string;
    ui: string;
}>;
