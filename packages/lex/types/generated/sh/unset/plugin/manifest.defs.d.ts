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
    /**
     * Options the member sets for the plugin, in a form Core draws on the plugin's page. The plugin reads them with sh.unset.plugin.settings.read.
     */
    settings?: Setting[];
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
        settings?: Setting[] | undefined;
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
        settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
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
    settings?: Setting[] | undefined;
}>;
type Setting = {
    $type?: 'sh.unset.plugin.manifest#setting';
    /**
     * The option's name in the values the plugin reads: a lowercase letter, then up to 39 of a-z, A-Z and 0-9.
     */
    key: string;
    /**
     * What the member sees beside it. Plain text, one line.
     */
    label: string;
    /**
     * A sentence under it, if it needs one. Plain text, one line.
     */
    description?: string;
    /**
     * toggle: on or off, off until set. text: one line, empty until set. choice: one of `choices`, the first until set.
     */
    kind: 'toggle' | 'text' | 'choice' | l.UnknownString;
    /**
     * For a choice only: 2 to 12 distinct options, each what the member sees and the value the plugin reads.
     */
    choices?: string[];
    /**
     * For text only: the most characters it takes. 200 when left out.
     */
    maxLength?: number;
};
export type { Setting };
declare const setting: l.TypedObjectSchema<"sh.unset.plugin.manifest#setting", l.Validator<Setting, Setting>>;
export { setting };
