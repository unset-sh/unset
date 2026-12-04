// What the editor may change inside a card of a kind with items (links, contact buttons, skills, projects, pictures), a
// code card's file or an article's words, and the checks it makes before a save sends it. A save sends a card's content
// whole, for a saved card or for a new one it creates, in the shape the owner's read gives it without `surface`
// (apps/api src/domains/profile/save-content.ts `CardContent`), every image use (a project's picture, an article's
// cover, each picture's library image and crop) included as it was read, or as a draft added since (DraftImage). The API answers a show or icon value it does
// not know, or a string longer than its schema allows, by refusing the whole save (422, apps/api
// src/modules/page/model.ts and src/modules/profile/model.ts `linksFields`, `contactFields`, `skillsFields`,
// `projectsFields`, `picturesFields`, `codeFields`, `articleFields`), so the editor offers only known values and holds
// each field within the lexicon's limits (lexicons/sh/unset/card/*.json): graphemes, which a member
// counts, and UTF-8 bytes, which the lexicon's maxLength counts and which are never fewer than the UTF-16 code units
// the API's schema counts.

import type { ContactButton, Crop, ImageUse, LinkIconName, LinkItem } from "./cards.ts";
import {
  type DraftImage,
  type ImageWrite,
  isDraftImage,
  type ProjectWrite,
  type CodeContent,
  type ArticleContent,
  type ItemContent,
  LINKS_LIMITS,
  CONTACT_LIMITS,
  SKILLS_LIMITS,
  PROJECTS_LIMITS,
  CODE_LIMITS,
  ARTICLE_LIMITS,
  PICTURES_LIMITS,
  CONTACT_PRESETS,
  withinLimit,
  isWebAddress,
  isPlainAddress,
} from "./content-model.ts";

export { parseContent } from "./content-json.ts";

export {
  type DraftImage,
  type ImageWrite,
  isDraftImage,
  type ProjectWrite,
  type LinksContent,
  type ContactContent,
  type SkillsContent,
  type ProjectsContent,
  type CodeContent,
  type ArticleContent,
  type PicturesContent,
  type ItemContent,
  type TextLimit,
  LINKS_LIMITS,
  CONTACT_LIMITS,
  SKILLS_LIMITS,
  PROJECTS_LIMITS,
  CODE_LIMITS,
  ARTICLE_LIMITS,
  PICTURES_LIMITS,
  PICTURES_SHOWS,
  PROJECTS_SHOWS,
  CONTACT_PRESETS,
  LINK_ICON_NAMES,
  LINKS_SHOWS,
  withinLimit,
  contentOf,
  sameContent,
  withShow,
  withProjectsShow,
  withPicturesShow,
  movedItem,
  withItem,
  itemField,
  isWebAddress,
  isPlainAddress,
} from "./content-model.ts";

/** What a link's form holds while the member edits it. Automatic leaves the icon to the address. */
export type LinkFields = { uri: string; label: string; icon: LinkIconName | "automatic" };

export const linkFields = (item?: LinkItem): LinkFields => ({
  uri: item?.uri ?? "",
  label: item?.label ?? "",
  icon: item?.icon ?? "automatic",
});

/** What is wrong with each field of a link's form, by field; empty when the link can be saved. */
export function linkErrors(fields: LinkFields): { uri?: string; label?: string } {
  const uri = fields.uri.trim();
  const errors: { uri?: string; label?: string } = {};
  if (uri === "") errors.uri = "Enter the address the link opens.";
  else if (!isWebAddress(uri)) errors.uri = "Use an address that starts with https:// or http://.";
  else if (!withinLimit(uri, LINKS_LIMITS.uri)) errors.uri = "That address is too long.";
  if (!withinLimit(fields.label.trim(), LINKS_LIMITS.label)) {
    errors.label = `Use at most ${LINKS_LIMITS.label.graphemes} characters.`;
  }
  return errors;
}

/**
 * The link the form makes, keeping what it does not show of the link it edits (its description). An empty label is
 * none, and the link says its address's host.
 */
export function linkOf(fields: LinkFields, was?: LinkItem): LinkItem {
  const label = fields.label.trim();
  return {
    uri: fields.uri.trim(),
    ...(label === "" ? {} : { label }),
    ...(was?.description === undefined ? {} : { description: was.description }),
    ...(fields.icon === "automatic" ? {} : { icon: fields.icon }),
  };
}

/**
 * What a contact button's form holds while the member edits it: its type, the address of each type (so switching
 * type keeps what was typed), its label and, for a link, its preset or none.
 */
export type ButtonFields = {
  type: ContactButton["type"];
  uri: string;
  address: string;
  label: string;
  preset: (typeof CONTACT_PRESETS)[number] | "none";
};

export const buttonFields = (button?: ContactButton): ButtonFields => ({
  type: button?.type ?? "link",
  uri: button?.type === "link" ? button.uri : "",
  address: button?.type === "email" ? button.address : "",
  label: button?.label ?? "",
  preset: button?.type === "link" ? (button.preset ?? "none") : "none",
});

/** What is wrong with each field of a contact button's form, by field; empty when the button can be saved. */
export function buttonErrors(fields: ButtonFields): { uri?: string; address?: string; label?: string } {
  const errors: { uri?: string; address?: string; label?: string } = {};
  if (fields.type === "link") {
    const uri = fields.uri.trim();
    if (uri === "") errors.uri = "Enter the address the button opens.";
    else if (!isWebAddress(uri)) errors.uri = "Use an address that starts with https:// or http://.";
    else if (!withinLimit(uri, CONTACT_LIMITS.uri)) errors.uri = "That address is too long.";
  } else {
    const address = fields.address.trim();
    if (address === "") errors.address = "Enter the email address the button writes to.";
    else if (!withinLimit(address, CONTACT_LIMITS.address) || !isPlainAddress(address)) {
      errors.address = "Use one email address, like name@example.com.";
    }
  }
  if (!withinLimit(fields.label.trim(), CONTACT_LIMITS.label)) {
    errors.label = `Use at most ${CONTACT_LIMITS.label.graphemes} characters.`;
  }
  return errors;
}

/** The button the form makes. An empty label is none: the button says its preset's words, or its address. */
export function buttonOf(fields: ButtonFields): ContactButton {
  const label = fields.label.trim();
  const labelled = label === "" ? {} : { label };
  if (fields.type === "email") return { type: "email", address: fields.address.trim(), ...labelled };
  return {
    type: "link",
    uri: fields.uri.trim(),
    ...(fields.preset === "none" ? {} : { preset: fields.preset }),
    ...labelled,
  };
}

/** What is wrong with a skill as typed, or undefined when it can be saved. */
export function skillError(skill: string): string | undefined {
  const text = skill.trim();
  if (text === "") return "Enter the skill.";
  if (!withinLimit(text, SKILLS_LIMITS.skill)) return `Use at most ${SKILLS_LIMITS.skill.graphemes} characters.`;
  return undefined;
}

/** What a project's form holds while the member edits it. */
export type ProjectFields = { title: string; tag: string; description: string; uri: string };

export const projectFields = (item?: ProjectWrite): ProjectFields => ({
  title: item?.title ?? "",
  tag: item?.tag ?? "",
  description: item?.description ?? "",
  uri: item?.uri ?? "",
});

/** What is wrong with each field of a project's form, by field; empty when the project can be saved. */
export function projectErrors(fields: ProjectFields): Partial<Record<keyof ProjectFields, string>> {
  const errors: Partial<Record<keyof ProjectFields, string>> = {};
  const title = fields.title.trim();
  const uri = fields.uri.trim();
  if (title === "") errors.title = "Enter the project's title.";
  else if (!withinLimit(title, PROJECTS_LIMITS.itemTitle)) {
    errors.title = `Use at most ${PROJECTS_LIMITS.itemTitle.graphemes} characters.`;
  }
  if (!withinLimit(fields.tag.trim(), PROJECTS_LIMITS.tag)) {
    errors.tag = `Use at most ${PROJECTS_LIMITS.tag.graphemes} characters.`;
  }
  if (!withinLimit(fields.description.trim(), PROJECTS_LIMITS.description)) {
    errors.description = `Use at most ${PROJECTS_LIMITS.description.graphemes} characters.`;
  }
  if (uri !== "" && !isWebAddress(uri)) errors.uri = "Use an address that starts with https:// or http://.";
  else if (!withinLimit(uri, PROJECTS_LIMITS.uri)) errors.uri = "That address is too long.";
  return errors;
}

/**
 * The project the form makes, with `image` as its picture (none when undefined), in the read's key order: title, tag,
 * description, uri, image. An empty tag, description or address is none.
 */
export function projectOf(fields: ProjectFields, image: ImageWrite | undefined): ProjectWrite {
  const tag = fields.tag.trim();
  const description = fields.description.trim();
  const uri = fields.uri.trim();
  return {
    title: fields.title.trim(),
    ...(tag === "" ? {} : { tag }),
    ...(description === "" ? {} : { description }),
    ...(uri === "" ? {} : { uri }),
    ...(image === undefined ? {} : { image }),
  };
}

/**
 * What a code card's form holds while the member edits it. An empty `language` is automatic: none is saved, and
 * readers guess it from the file name.
 */
export type CodeFields = { fileName: string; language: string; text: string };

/** Code with its line ends as a text box gives them back: `\n` only (HTML's textarea value normalises them). */
const textBoxLines = (text: string): string => text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");

export const codeFields = (content: CodeContent): CodeFields => ({
  fileName: content.fileName ?? "",
  language: content.language ?? "",
  text: textBoxLines(content.text),
});

/** What is wrong with each field of a code card's form, by field; empty when it can be saved. */
export function codeErrors(fields: CodeFields): Partial<Record<keyof CodeFields, string>> {
  const errors: Partial<Record<keyof CodeFields, string>> = {};
  if (!withinLimit(fields.fileName.trim(), CODE_LIMITS.fileName)) {
    errors.fileName = `Use at most ${CODE_LIMITS.fileName.graphemes} characters.`;
  }
  if (!withinLimit(fields.language, CODE_LIMITS.language)) errors.language = "Pick a language from the list.";
  if (fields.text.trim() === "") errors.text = "Add some code, or delete the card.";
  else if (!withinLimit(fields.text, CODE_LIMITS.text)) {
    errors.text = `Use at most ${CODE_LIMITS.text.graphemes.toLocaleString("en")} characters.`;
  }
  return errors;
}

/**
 * The code card the form makes, in the read's key order. The code is kept as typed, its spaces included; code the
 * member left as it was (`was`) keeps its stored line ends, which the text box gave back as `\n`, so opening the form
 * and pressing Done changes nothing.
 */
export function codeOf(fields: CodeFields, was: CodeContent): CodeContent {
  const fileName = fields.fileName.trim();
  return {
    kind: "code",
    ...(fileName === "" ? {} : { fileName }),
    ...(fields.language === "" ? {} : { language: fields.language }),
    text: fields.text === textBoxLines(was.text) ? was.text : fields.text,
  };
}

/**
 * What an article's form holds while the member edits it. `published` is the day it came out (YYYY-MM-DD, as a date
 * field gives it), or "" for none.
 */
export type ArticleFields = { uri: string; title: string; description: string; published: string };

/** The day, in UTC, that a stored `publishedAt` names, or "" when it names none. */
const dayOf = (publishedAt: string | undefined): string => {
  const date = publishedAt === undefined ? Number.NaN : Date.parse(publishedAt);
  return Number.isNaN(date) ? "" : new Date(date).toISOString().slice(0, 10);
};

export const articleFields = (content: ArticleContent): ArticleFields => ({
  uri: content.uri,
  title: content.title,
  description: content.description ?? "",
  published: dayOf(content.publishedAt),
});

/** What is wrong with each field of an article's form, by field; empty when it can be saved. */
export function articleErrors(fields: ArticleFields): Partial<Record<keyof ArticleFields, string>> {
  const errors: Partial<Record<keyof ArticleFields, string>> = {};
  const uri = fields.uri.trim();
  const title = fields.title.trim();
  if (uri === "") errors.uri = "Enter the article's address.";
  else if (!isWebAddress(uri)) errors.uri = "Use an address that starts with https:// or http://.";
  else if (!withinLimit(uri, ARTICLE_LIMITS.uri)) errors.uri = "That address is too long.";
  if (title === "") errors.title = "Enter the article's title.";
  else if (!withinLimit(title, ARTICLE_LIMITS.title)) {
    errors.title = `Use at most ${ARTICLE_LIMITS.title.graphemes} characters.`;
  }
  if (!withinLimit(fields.description.trim(), ARTICLE_LIMITS.description)) {
    errors.description = `Use at most ${ARTICLE_LIMITS.description.graphemes} characters.`;
  }
  if (fields.published !== "" && dayOf(`${fields.published}T00:00:00Z`) !== fields.published) {
    errors.published = "Enter the day it came out, or leave it empty.";
  }
  return errors;
}

/**
 * The article the form makes, with `cover` (none when undefined), in the read's key order: kind, uri, title,
 * description, cover, publishedAt. A date the member left on its day keeps the time it was stored with; a new day is
 * that day's start in UTC. An empty description or day is none.
 */
export function articleOf(fields: ArticleFields, was: ArticleContent, cover: ImageWrite | undefined): ArticleContent {
  const description = fields.description.trim();
  const publishedAt =
    fields.published === ""
      ? undefined
      : fields.published === dayOf(was.publishedAt)
        ? was.publishedAt
        : `${fields.published}T00:00:00.000Z`;
  return {
    kind: "article",
    uri: fields.uri.trim(),
    title: fields.title.trim(),
    ...(description === "" ? {} : { description }),
    ...(cover === undefined ? {} : { cover }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
  };
}

/** What is wrong with a picture's description as typed, or undefined when it can be saved. */
export const altError = (alt: string): string | undefined =>
  withinLimit(alt.trim(), PICTURES_LIMITS.alt) ? undefined : `Use at most ${PICTURES_LIMITS.alt.graphemes} characters.`;

/**
 * The picture described as `alt` (trimmed), in the read's key order (image or draft, alt, crop). Its library image or
 * draft and its crop stay exactly as they were: a save may name only an image already on the card (`image_new`) or a
 * draft.
 */
export const withAlt = <U extends ImageWrite>(use: U, alt: string): U =>
  ({
    ...(isDraftImage(use) ? { draft: use.draft } : { image: use.image }),
    alt: alt.trim(),
    ...(use.crop === undefined ? {} : { crop: use.crop }),
  }) as U;

/** The picture shown through `crop`, or whole for none, in the read's key order (image or draft, alt, crop). */
export const withCrop = <U extends ImageWrite>(use: U, crop: Crop | undefined): U =>
  ({
    ...(isDraftImage(use) ? { draft: use.draft } : { image: use.image }),
    alt: use.alt,
    ...(crop === undefined ? {} : { crop }),
  }) as U;

/** A new picture's use: its draft, with no description yet. */
export const draftUse = (draft: string): DraftImage => ({ draft, alt: "" });

/** The image uses `content` holds, by place: each picture, each project's picture (or none), an article's cover. */
function usesOf(content: ItemContent): readonly (ImageWrite | undefined)[] {
  switch (content.kind) {
    case "pictures":
      return content.images;
    case "projects":
      return content.items.map((item) => item.image);
    case "article":
      return [content.cover];
    default:
      return [];
  }
}

/**
 * The library image each draft `sent` named became, by draft id, read from the card a save wrote (`read`): the image
 * use at the draft's place, when the card holds as many uses as were sent and the one there is a library image with
 * the draft's description and crop. A save publishes each draft where it was sent (apps/api src/domains/profile/
 * own-documents.ts), and the answer names no images, so the card's own fields are the evidence.
 */
export function publishedDrafts(sent: ItemContent, read: ItemContent | null): Map<string, ImageUse["image"]> {
  const published = new Map<string, ImageUse["image"]>();
  if (read === null || read.kind !== sent.kind) return published;
  const before = usesOf(sent);
  const after = usesOf(read);
  if (before.length !== after.length) return published;
  before.forEach((use, at) => {
    const now = after[at];
    if (use === undefined || now === undefined || !isDraftImage(use) || isDraftImage(now)) return;
    if (now.alt === use.alt && JSON.stringify(now.crop) === JSON.stringify(use.crop))
      published.set(use.draft, now.image);
  });
  return published;
}

/** `use` as the library image its draft became, when `published` names it; else as it is. */
function publishedUse<U extends ImageWrite | undefined>(use: U, published: ReadonlyMap<string, ImageUse["image"]>) {
  if (use === undefined || !isDraftImage(use)) return use;
  const image = published.get(use.draft);
  if (image === undefined) return use;
  return { image, alt: use.alt, ...(use.crop === undefined ? {} : { crop: use.crop }) } satisfies ImageUse;
}

/**
 * `content` with every draft `published` names as the library image it became, keeping its description and crop as
 * they stand in `content`, so a draft the member described again while the save was out keeps the new description.
 */
export function withPublished(content: ItemContent, published: ReadonlyMap<string, ImageUse["image"]>): ItemContent {
  if (published.size === 0) return content;
  switch (content.kind) {
    case "pictures":
      return { ...content, images: content.images.map((use) => publishedUse(use, published)) };
    case "projects":
      return {
        ...content,
        items: content.items.map((item) =>
          item.image === undefined ? item : { ...item, image: publishedUse(item.image, published) },
        ),
      };
    case "article":
      return content.cover === undefined ? content : { ...content, cover: publishedUse(content.cover, published) };
    default:
      return content;
  }
}
