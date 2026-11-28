import { l } from '@atproto/lex-schema';
import * as MdDefs from './md/defs.defs.ts';
import * as EmbedDefs from './embed/defs.defs.ts';
import * as CardLinks from './card/links.defs.ts';
import * as CardButtons from './card/buttons.defs.ts';
import * as CardShowcase from './card/showcase.defs.ts';
declare const $nsid = "sh.unset.card";
type $nsid = typeof $nsid;
export { $nsid };
/** One card, listed by any page: an account's profile page (sh.unset.actor.page) and, later, a community page. It is not tied to the profile. It is shown only on a page whose cards list names it, in that order, and a card with nothing to show (an empty list, for example) is hidden. Readers apply the listing page's visibility to it. */
type Main = {
    $type: 'sh.unset.card';
    /**
     * What the card holds: a markdown document, pictures from the library, links, buttons, or a showcase. The links, buttons, and showcase names are sh.unset.card.* and may be revised before these lexicons are published.
     */
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    /**
     * Width on wide screens. Absent or unknown means full.
     */
    width?: 'full' | 'half' | l.UnknownString;
    /**
     * How the card's outer surface is drawn. Absent or unknown means filled.
     */
    surface?: 'filled' | 'outlined' | 'plain' | l.UnknownString;
    /**
     * When the card was first created.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** One card, listed by any page: an account's profile page (sh.unset.actor.page) and, later, a community page. It is not tied to the profile. It is shown only on a page whose cards list names it, in that order, and a card with nothing to show (an empty list, for example) is hidden. Readers apply the listing page's visibility to it. */
declare const main: l.RecordSchema<"tid", "sh.unset.card", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.card";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.card", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        width?: ("full" | "half" | l.UnknownString) | undefined;
        content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
        surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
        $type: "sh.unset.card";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        width?: ("full" | "half" | l.UnknownString) | undefined;
        content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
        surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
        $type: "sh.unset.card";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt?: l.DatetimeString | undefined;
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<EmbedDefs.Pictures> | l.$Typed<CardLinks.Main> | l.$Typed<CardButtons.Main> | l.$Typed<CardShowcase.Main>;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    $type: "sh.unset.card";
}>;
