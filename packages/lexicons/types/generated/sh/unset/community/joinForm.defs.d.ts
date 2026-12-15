import { l } from '@atproto/lex-schema';
declare const $nsid = "sh.unset.community.joinForm";
type $nsid = typeof $nsid;
export { $nsid };
/** What a community shows people who ask to join it: its rules, and the questions they answer on the request. Written by the group in its public space of type sh.unset.community (skey public), so anyone may read it. The answers travel in the request's message (org.atgrp.requestJoin), which only the person asking and those who admit people see. */
type Main = {
    $type: 'sh.unset.community.joinForm';
    /**
     * In the order they are shown.
     */
    rules: Rule[];
    /**
     * In the order they are asked.
     */
    questions: string[];
};
export type { Main };
/** What a community shows people who ask to join it: its rules, and the questions they answer on the request. Written by the group in its public space of type sh.unset.community (skey public), so anyone may read it. The answers travel in the request's message (org.atgrp.requestJoin), which only the person asking and those who admit people see. */
declare const main: l.RecordSchema<"literal:self", "sh.unset.community.joinForm", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.community.joinForm";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.community.joinForm", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        rules: Rule[];
        questions: string[];
        $type: "sh.unset.community.joinForm";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        rules: Rule[];
        questions: string[];
        $type: "sh.unset.community.joinForm";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    rules: Rule[];
    questions: string[];
    $type: "sh.unset.community.joinForm";
}>;
type Rule = {
    $type?: 'sh.unset.community.joinForm#rule';
    title: string;
    text?: string;
};
export type { Rule };
declare const rule: l.TypedObjectSchema<"sh.unset.community.joinForm#rule", l.Validator<Rule, Rule>>;
export { rule };
