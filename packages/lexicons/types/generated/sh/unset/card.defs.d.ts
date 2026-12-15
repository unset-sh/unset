import { l } from '@atproto/lex-schema';
import * as MdDefs from './md/defs.defs.ts';
import * as CardPictures from './card/pictures.defs.ts';
import * as CardLinks from './card/links.defs.ts';
import * as CardContact from './card/contact.defs.ts';
import * as CardCode from './card/code.defs.ts';
import * as CardProjects from './card/projects.defs.ts';
import * as CardSkills from './card/skills.defs.ts';
import * as CardArticle from './card/article.defs.ts';
import * as CardEmbed from './card/embed.defs.ts';
declare const $nsid = "sh.unset.card";
type $nsid = typeof $nsid;
export { $nsid };
/** One card, listed by any page: an account's profile page (sh.unset.actor.page) or a community's tab page, which is an sh.unset.actor.page in one of the group's spaces. It is not tied to the profile. It is shown only on a page whose cards list names it, in that order, and a card with nothing to show (an empty list, for example) is hidden. Readers apply the listing page's visibility to it. */
type Main = {
    $type: 'sh.unset.card';
    /**
     * What the card holds: a markdown document, pictures, links, contact buttons, a code snippet, projects, skills, an article, or another site's player. Readers hide a card whose kind they do not know.
     */
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    /**
     * How the card's outer surface is drawn, on every page that shows it. Absent or unknown means filled. Pictures, code and embeds have no filled surface: readers draw filled as outlined.
     */
    surface?: 'filled' | 'outlined' | 'plain' | l.UnknownString;
    /**
     * What the card's pictures show that a viewer may want blurred or hidden, for the whole card as a post's self-labels are: the values other atproto apps know (com.atproto.label.defs#selfLabel). Absent or empty means none. Readers ignore values they do not know.
     */
    labels?: ('nudity' | 'sexual' | 'porn' | 'graphic-media' | l.UnknownString)[];
    /**
     * When the card was first created.
     */
    createdAt?: l.DatetimeString;
};
export type { Main };
/** One card, listed by any page: an account's profile page (sh.unset.actor.page) or a community's tab page, which is an sh.unset.actor.page in one of the group's spaces. It is not tied to the profile. It is shown only on a page whose cards list names it, in that order, and a card with nothing to show (an empty list, for example) is hidden. Readers apply the listing page's visibility to it. */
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
        content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
        surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
        labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
        /**
         * When the card was first created.
         */
         | undefined;
        $type: "sh.unset.card";
    };
    (input: Omit<Omit<Main, "$type">, "$type">): {
        createdAt?: l.DatetimeString | undefined;
        content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
        surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
        labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
        /**
         * When the card was first created.
         */
         | undefined;
        $type: "sh.unset.card";
    };
};
export declare const $assert: (input: unknown, options?: l.ValidateOptions) => asserts input is {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
};
export declare const $check: (input: unknown, options?: l.ValidateOptions) => void;
export declare const $cast: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
};
export declare const $ifMatches: <I>(input: I, options?: l.ValidateOptions) => (I & {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
}) | undefined;
export declare const $matches: <I>(input: I, options?: l.ValidateOptions) => input is I & {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
};
export declare const $parse: (input: unknown, options?: l.ParseOptions) => {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
};
export declare const $safeParse: (input: unknown, options?: l.ParseOptions) => l.ValidationResult<{
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
}>;
export declare const $validate: <I>(input: I, options?: l.ValidateOptions) => I & {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
};
export declare const $safeValidate: <I>(input: I, options?: l.ValidateOptions) => l.ValidationResult<I & {
    createdAt?: l.DatetimeString | undefined;
    content: l.$Typed<MdDefs.Document> | l.$Typed<CardPictures.Main> | l.$Typed<CardLinks.Main> | l.$Typed<CardContact.Main> | l.$Typed<CardCode.Main> | l.$Typed<CardProjects.Main> | l.$Typed<CardSkills.Main> | l.$Typed<CardArticle.Main> | l.$Typed<CardEmbed.Main> | l.Unknown$TypedObject;
    surface?: ("filled" | "outlined" | "plain" | l.UnknownString) | undefined;
    labels?: ("nudity" | "sexual" | "porn" | "graphic-media" | l.UnknownString)[]
    /**
     * When the card was first created.
     */
     | undefined;
    $type: "sh.unset.card";
}>;
