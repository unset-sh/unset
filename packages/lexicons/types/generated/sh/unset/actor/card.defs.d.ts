import { l } from '@atproto/lex-schema';
import * as BlockText from '../block/text.defs.ts';
import * as BlockLinks from '../block/links.defs.ts';
import * as BlockShowcase from '../block/showcase.defs.ts';
import * as BlockGallery from '../block/gallery.defs.ts';
import * as BlockButtons from '../block/buttons.defs.ts';
declare const $nsid = "sh.unset.actor.card";
type $nsid = typeof $nsid;
export { $nsid };
/** One card on an account's unset.sh profile page. It is shown only on a page (sh.unset.actor.page) whose cards list names it, in that order, and a block with nothing to show (an empty list, for example) is hidden. Readers apply that page's visibility to it. */
type Main = {
    $type: 'sh.unset.actor.card';
    /**
     * What the card holds: one of the sh.unset.block types. Other apps may add their own types; readers hide types they do not know.
     */
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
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
/** One card on an account's unset.sh profile page. It is shown only on a page (sh.unset.actor.page) whose cards list names it, in that order, and a block with nothing to show (an empty list, for example) is hidden. Readers apply that page's visibility to it. */
declare const main: l.RecordSchema<"tid", "sh.unset.actor.card", l.Validator<Omit<Main, "$type">, Omit<Main, "$type">>>;
export { main };
declare const $type = "sh.unset.actor.card";
type $type = typeof $type;
export { $type };
export declare const $isTypeOf: <TValue extends {
    $type?: unknown;
}>(value: TValue) => value is l.TypedRecord<"sh.unset.actor.card", TValue>;
export declare const $build: {
    (input: Omit<Omit<Main, "$type">, "$type">): {
        width?: ("full" | "half" | l.UnknownString) | undefined;
        content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
        surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
        createdAt?: l.DatetimeString | undefined;
        $type: "sh.unset.actor.card";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        width?: ("full" | "half" | l.UnknownString) | undefined;
        content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
        surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
        createdAt?: l.DatetimeString | undefined;
        $type: "sh.unset.actor.card";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    width?: ("full" | "half" | l.UnknownString) | undefined;
    content: l.$Typed<BlockText.Main> | l.$Typed<BlockLinks.Main> | l.$Typed<BlockShowcase.Main> | l.$Typed<BlockButtons.Main> | l.$Typed<BlockGallery.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    createdAt?: l.DatetimeString | undefined;
    $type: "sh.unset.actor.card";
}>;
