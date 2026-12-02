// What the editor may change inside a card of a kind with items (links, contact buttons, skills, projects, pictures), a
// code card's file or an article's words, and the checks it makes before a save sends it. A save sends a card's content
// whole, for a saved card or for a new one it creates, in the shape the owner's read gives it without `surface`
// (apps/api src/domains/profile/save-content.ts `CardContent`), every image use (a project's picture, an article's
// cover, each picture's library image and crop) included as it was read, or as a draft added since (DraftImage). The API answers a show or icon value it does
// not know, or a string longer than its schema allows, by refusing the whole save (422, apps/api
// src/modules/page/model.ts and src/modules/profile/model.ts `linksFields`, `contactFields`, `skillsFields`,
// `projectsFields`, `picturesFields`, `codeFields`, `articleFields`), so the editor offers only known values and holds
// each field within the lexicon's limits (packages/lexicons/lexicons/sh/unset/card/*.json): graphemes, which a member
// counts, and UTF-8 bytes, which the lexicon's maxLength counts and which are never fewer than the UTF-16 code units
// the API's schema counts.

import { graphemeCount } from "#lib/profile-limits.ts";
import type { CardOf, ContactButton, Crop, ImageUse, LinkIconName, LinkItem, OwnedBody, ProjectItem } from "./cards.ts";

/**
 * A picture added since the page opened, before a save publishes it: the id of the draft POST /me/images answered,
 * which lasts a day, with its description and crop (apps/api src/modules/profile/model.ts `ImageWrite`). A save that
 * names a draft that has gone is refused with `image_draft_missing`, naming the field.
 */
export type DraftImage = { readonly draft: string; readonly alt: string; readonly crop?: Crop };

/** An image use a save may send: a library image already on the card, or a draft. */
export type ImageWrite = ImageUse | DraftImage;

/** Whether `use` is a draft, not yet a library image. */
export const isDraftImage = (use: ImageWrite): use is DraftImage => "draft" in use;

/** A project as a save may send it: its picture may be a draft. */
export type ProjectWrite = Omit<ProjectItem, "image"> & { readonly image?: ImageWrite };

/** A links card's content: what a save sends for it. */
export type LinksContent = Omit<CardOf<"links">, "surface" | "layout">;

/** A contact card's content: what a save sends for it. */
export type ContactContent = Omit<CardOf<"contact">, "surface" | "layout">;

/** A skills card's content: what a save sends for it. */
export type SkillsContent = Omit<CardOf<"skills">, "surface" | "layout">;

/** A projects card's content: what a save sends for it. */
export type ProjectsContent = Omit<CardOf<"projects">, "surface" | "layout" | "items"> & {
  readonly items: readonly ProjectWrite[];
};

/** A code card's content: what a save sends for it. */
export type CodeContent = Omit<CardOf<"code">, "surface" | "layout">;

/** An article card's content: what a save sends for it. */
export type ArticleContent = Omit<CardOf<"article">, "surface" | "layout" | "cover"> & { readonly cover?: ImageWrite };

/** A pictures card's content: what a save sends for it. */
export type PicturesContent = Omit<CardOf<"pictures">, "surface" | "layout" | "images"> & {
  readonly images: readonly ImageWrite[];
};

/** The content of a card the editor changes in place: its items, a code card's file, or an article's words. */
export type ItemContent =
  LinksContent | ContactContent | SkillsContent | ProjectsContent | PicturesContent | CodeContent | ArticleContent;

/** A limit on a text field: at most `bytes` UTF-8 bytes and, when given, `graphemes` user-perceived characters. */
export type TextLimit = { readonly bytes: number; readonly graphemes?: number };

/** The lexicon's limits for a links card. */
export const LINKS_LIMITS = {
  items: 20,
  title: { graphemes: 100, bytes: 1000 },
  uri: { bytes: 2000 },
  label: { graphemes: 100, bytes: 1000 },
  description: { graphemes: 200, bytes: 2000 },
} as const satisfies Record<string, number | TextLimit>;

/** The lexicon's limits for a contact card. */
export const CONTACT_LIMITS = {
  buttons: 5,
  heading: { graphemes: 120, bytes: 1200 },
  text: { graphemes: 400, bytes: 4000 },
  uri: { bytes: 2000 },
  address: { bytes: 254 },
  label: { graphemes: 40, bytes: 400 },
} as const satisfies Record<string, number | TextLimit>;

/** The lexicon's limits for a skills card (skills.json). */
export const SKILLS_LIMITS = {
  items: 30,
  skill: { graphemes: 40, bytes: 400 },
} as const satisfies Record<string, number | TextLimit>;

/** The lexicon's limits for a projects card (projects.json). */
export const PROJECTS_LIMITS = {
  items: 15,
  title: { graphemes: 100, bytes: 1000 },
  itemTitle: { graphemes: 120, bytes: 1200 },
  tag: { graphemes: 40, bytes: 400 },
  description: { graphemes: 300, bytes: 3000 },
  uri: { bytes: 2000 },
} as const satisfies Record<string, number | TextLimit>;

/** The lexicon's limits for a code card (code.json). */
export const CODE_LIMITS = {
  fileName: { graphemes: 100, bytes: 400 },
  language: { bytes: 32 },
  text: { graphemes: 10_000, bytes: 40_000 },
} as const satisfies Record<string, TextLimit>;

/** The lexicon's limits for an article card (article.json), and the API schema's for its date. */
export const ARTICLE_LIMITS = {
  uri: { bytes: 2000 },
  title: { graphemes: 200, bytes: 2000 },
  description: { graphemes: 300, bytes: 3000 },
  publishedAt: { bytes: 64 },
} as const satisfies Record<string, TextLimit>;

/** The lexicon's limits for a pictures card (pictures.json, sh.unset.embed.defs#imageRef `alt`). */
export const PICTURES_LIMITS = {
  images: 100,
  alt: { graphemes: 2000, bytes: 6000 },
} as const satisfies Record<string, number | TextLimit>;

/** How a pictures card can show its pictures (pictures.json `show`). */
export const PICTURES_SHOWS = ["one", "carousel", "mosaic"] as const;

/** How a projects card can show its projects (projects.json `show`): with their descriptions, or titles only. */
export const PROJECTS_SHOWS = ["full", "titles"] as const;

/** The presets a contact link may take (contact.json `knownValues`), each with its own words and icon. */
export const CONTACT_PRESETS = ["book-call", "hire", "subscribe"] as const;

/** The icon names the lexicon knows (links.json `knownValues`), in the order the editor offers them. */
export const LINK_ICON_NAMES = [
  "website",
  "link",
  "email",
  "bluesky",
  "github",
  "tangled",
  "leaflet",
  "mastodon",
  "matrix",
] as const satisfies readonly LinkIconName[];

/** How a links card can show its links (links.json `show`). */
export const LINKS_SHOWS = ["list", "icons"] as const;

const utf8 = new TextEncoder();

/** Whether `text` is within `limit`. */
export function withinLimit(text: string, limit: TextLimit): boolean {
  if (utf8.encode(text).length > limit.bytes) return false;
  return limit.graphemes === undefined || graphemeCount(text) <= limit.graphemes;
}

/** The content of `body` when the editor changes it in place, or null for a card of another kind. */
export function contentOf(body: OwnedBody): ItemContent | null {
  switch (body.kind) {
    case "links":
    case "contact":
    case "skills":
    case "projects":
    case "pictures":
    case "code":
    case "article": {
      const { surface: _surface, ...content } = body;
      return content;
    }
    default:
      return null;
  }
}

/**
 * Whether two contents hold the same. Content keeps the key order the owner's read gives it (apps/api src/domains/
 * profile/card-kinds.ts: a card's kind, title or heading and text, show, then its list; a link's uri, label,
 * description, icon; a button's type, address or uri, preset, label; a project's title, tag, description, uri, image;
 * a code card's kind, fileName, language, text; an article's kind, uri, title, description, cover, publishedAt; a
 * pictures card's kind, images, show; an image use's image, alt, crop), which contentOf keeps and every builder here
 * follows, so their JSON compares them.
 */
export const sameContent = (a: ItemContent | null, b: ItemContent | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** A links card's content shown as `show`, with its keys in the read's order. */
export const withShow = (content: LinksContent, show: (typeof LINKS_SHOWS)[number]): LinksContent => ({
  kind: "links",
  ...(content.title === undefined ? {} : { title: content.title }),
  show,
  items: content.items,
});

/** A projects card's content shown as `show`, with its keys in the read's order. */
export const withProjectsShow = (content: ProjectsContent, show: (typeof PROJECTS_SHOWS)[number]): ProjectsContent => ({
  kind: "projects",
  ...(content.title === undefined ? {} : { title: content.title }),
  show,
  items: content.items,
});

/** A pictures card's content shown as `show`, with its keys in the read's order. */
export const withPicturesShow = (content: PicturesContent, show: (typeof PICTURES_SHOWS)[number]): PicturesContent => ({
  kind: "pictures",
  images: content.images,
  show,
});

/** `list` with the entry at `from` moved to `to`, or null when either is outside it or they are the same. */
export function movedItem<T>(list: readonly T[], from: number, to: number): T[] | null {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return null;
  const next = [...list];
  const [entry] = next.splice(from, 1) as [T];
  next.splice(to, 0, entry);
  return next;
}

/** `list` with `entry` at `at`, in place of the one there (ES2023 `with`), or after the last at the list's length. */
export const withItem = <T>(list: readonly T[], at: number, entry: T): T[] =>
  at >= list.length ? [...list, entry] : list.with(at, entry);

/**
 * The item a refusal's `field` names inside the content ("items/3/uri": item 3, its `uri`; "images/4/crop/x": picture
 * 4, its `crop`), or undefined when it names a field of the card itself (apps/api src/domains/profile/save-content.ts
 * `CONTENT_FIELD`).
 */
export function itemField(field: string | undefined): { index: number; key: string | undefined } | undefined {
  const found =
    field === undefined ? null : /^(?:items|buttons|images)\/([0-9]{1,3})(?:\/([a-z]+)(?:\/[a-z]+)?)?$/i.exec(field);
  if (found === null) return undefined;
  return { index: Number(found[1]), key: found[2] };
}

/** An address a reader opens as a link: http or https only (apps/api src/domains/profile/card-kinds.ts webAddress). */
export function isWebAddress(uri: string): boolean {
  const protocol = URL.parse(uri)?.protocol;
  return protocol === "http:" || protocol === "https:";
}

/**
 * Whether `address` is one plain email address: one @, a dot in the domain, no white space and none of mailto's
 * separators (RFC 6068 §2), so a mailto link made of it cannot add a recipient, a header or a body. The API refuses
 * any other (apps/api src/domains/profile/save-content.ts PLAIN_ADDRESS), and a reader draws no link for one.
 */
export const isPlainAddress = (address: string): boolean =>
  /^[^\s@?#&%,;:/\\<>"]+@[^\s@?#&%,;:/\\<>"]+\.[^\s@?#&%,;:/\\<>".]+$/.test(address);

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

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` has only the `allowed` keys. */
const onlyKeys = (value: Json, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key));

/** Whether `value` is absent, or a string of at most `units` UTF-16 code units (and at least `least`). */
const optionalString = (value: unknown, units: number, least = 0): boolean =>
  value === undefined || (typeof value === "string" && value.length >= least && value.length <= units);

const known = <T extends string>(values: readonly T[], value: unknown): boolean =>
  value === undefined || values.some((each) => each === value);

function linkItemOf(value: unknown): LinkItem | null {
  if (!isObject(value) || !onlyKeys(value, ["uri", "label", "description", "icon"])) return null;
  const { uri, label, description, icon } = value;
  if (typeof uri !== "string" || !optionalString(uri, LINKS_LIMITS.uri.bytes, 1) || !isWebAddress(uri)) return null;
  if (!optionalString(label, LINKS_LIMITS.label.bytes) || !optionalString(description, LINKS_LIMITS.description.bytes))
    return null;
  if (!known(LINK_ICON_NAMES, icon)) return null;
  return value as LinkItem;
}

function buttonOfJson(value: unknown): ContactButton | null {
  if (!isObject(value)) return null;
  const { type, uri, address, preset, label } = value;
  if (!optionalString(label, CONTACT_LIMITS.label.bytes)) return null;
  if (type === "link") {
    if (!onlyKeys(value, ["type", "uri", "preset", "label"]) || typeof uri !== "string") return null;
    return optionalString(uri, CONTACT_LIMITS.uri.bytes, 1) && isWebAddress(uri) && known(CONTACT_PRESETS, preset)
      ? (value as ContactButton)
      : null;
  }
  if (type !== "email" || !onlyKeys(value, ["type", "address", "label"]) || typeof address !== "string") return null;
  return optionalString(address, CONTACT_LIMITS.address.bytes) && isPlainAddress(address)
    ? (value as ContactButton)
    : null;
}

function contactOfJson(value: Json): ContactContent | null {
  if (!onlyKeys(value, ["kind", "heading", "text", "buttons"])) return null;
  const { heading, text, buttons } = value;
  if (!optionalString(heading, CONTACT_LIMITS.heading.bytes) || !optionalString(text, CONTACT_LIMITS.text.bytes))
    return null;
  if (!Array.isArray(buttons) || buttons.length > CONTACT_LIMITS.buttons) return null;
  return buttons.every((button) => buttonOfJson(button) !== null) ? (value as ContactContent) : null;
}

const CROP_ASPECTS = ["1:1", "2:1", "1:2"] as const;

/** Whether `value` is an integer from `least` to `most`. */
const integer = (value: unknown, least: number, most: number): boolean =>
  Number.isInteger(value) && (value as number) >= least && (value as number) <= most;

/** A draft's id as the API's schema takes it: a UUID (apps/api src/modules/profile/model.ts `ImageWrite`). */
const DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An image use as the API's schema takes it in a save (apps/api src/modules/profile/model.ts `ImageWrite`: a library
 * image's `ImageUse`, or a draft by its id; `Crop`), or null.
 */
function imageUseOf(value: unknown): ImageWrite | null {
  if (!isObject(value)) return null;
  const { image, draft, alt, crop } = value;
  if (draft !== undefined) {
    if (!onlyKeys(value, ["draft", "alt", "crop"]) || typeof draft !== "string" || !DRAFT_ID.test(draft)) return null;
  } else {
    if (!onlyKeys(value, ["image", "alt", "crop"])) return null;
    if (!isObject(image) || !onlyKeys(image, ["uri", "cid"])) return null;
    if (typeof image.uri !== "string" || !optionalString(image.uri, 8192, 1)) return null;
    if (typeof image.cid !== "string" || !optionalString(image.cid, 256, 1)) return null;
  }
  if (typeof alt !== "string" || !optionalString(alt, 6000)) return null;
  if (crop === undefined) return value as ImageWrite;
  if (!isObject(crop) || !onlyKeys(crop, ["aspect", "x", "y", "width", "height"])) return null;
  if (crop.aspect === undefined || !known(CROP_ASPECTS, crop.aspect)) return null;
  const inFrame = integer(crop.x, 0, 9999) && integer(crop.y, 0, 9999);
  return inFrame && integer(crop.width, 1, 10_000) && integer(crop.height, 1, 10_000) ? (value as ImageWrite) : null;
}

function skillsOfJson(value: Json): SkillsContent | null {
  if (!onlyKeys(value, ["kind", "items"])) return null;
  const { items } = value;
  if (!Array.isArray(items) || items.length > SKILLS_LIMITS.items) return null;
  const valid = items.every((item) => typeof item === "string" && optionalString(item, SKILLS_LIMITS.skill.bytes));
  return valid ? (value as SkillsContent) : null;
}

function projectOfJson(value: unknown): ProjectWrite | null {
  if (!isObject(value) || !onlyKeys(value, ["title", "tag", "description", "uri", "image"])) return null;
  const { title, tag, description, uri, image } = value;
  if (typeof title !== "string" || !optionalString(title, PROJECTS_LIMITS.itemTitle.bytes)) return null;
  if (!optionalString(tag, PROJECTS_LIMITS.tag.bytes)) return null;
  if (!optionalString(description, PROJECTS_LIMITS.description.bytes)) return null;
  if (uri !== undefined && (typeof uri !== "string" || !optionalString(uri, PROJECTS_LIMITS.uri.bytes, 1))) return null;
  if (uri !== undefined && !isWebAddress(uri)) return null;
  return image === undefined || imageUseOf(image) !== null ? (value as ProjectWrite) : null;
}

function projectsOfJson(value: Json): ProjectsContent | null {
  if (!onlyKeys(value, ["kind", "title", "show", "items"])) return null;
  const { title, show, items } = value;
  if (!optionalString(title, PROJECTS_LIMITS.title.bytes) || !known(PROJECTS_SHOWS, show)) return null;
  if (!Array.isArray(items) || items.length > PROJECTS_LIMITS.items) return null;
  return items.every((item) => projectOfJson(item) !== null) ? (value as ProjectsContent) : null;
}

function codeOfJson(value: Json): CodeContent | null {
  if (!onlyKeys(value, ["kind", "fileName", "language", "text"])) return null;
  const { fileName, language, text } = value;
  if (!optionalString(fileName, CODE_LIMITS.fileName.bytes)) return null;
  if (!optionalString(language, CODE_LIMITS.language.bytes)) return null;
  return typeof text === "string" && optionalString(text, CODE_LIMITS.text.bytes) ? (value as CodeContent) : null;
}

function articleOfJson(value: Json): ArticleContent | null {
  if (!onlyKeys(value, ["kind", "uri", "title", "description", "cover", "publishedAt"])) return null;
  const { uri, title, description, cover, publishedAt } = value;
  if (typeof uri !== "string" || !optionalString(uri, ARTICLE_LIMITS.uri.bytes, 1) || !isWebAddress(uri)) return null;
  if (typeof title !== "string" || !optionalString(title, ARTICLE_LIMITS.title.bytes)) return null;
  if (!optionalString(description, ARTICLE_LIMITS.description.bytes)) return null;
  if (!optionalString(publishedAt, ARTICLE_LIMITS.publishedAt.bytes, 1)) return null;
  return cover === undefined || imageUseOf(cover) !== null ? (value as ArticleContent) : null;
}

/**
 * A pictures card's content. A picture listed twice, and one not already on the card, are left to the API, which
 * names the picture (`image_repeat`, `image_new`) so the editor can say which.
 */
function picturesOfJson(value: Json): PicturesContent | null {
  if (!onlyKeys(value, ["kind", "images", "show"])) return null;
  const { images, show } = value;
  if (!known(PICTURES_SHOWS, show)) return null;
  if (!Array.isArray(images) || images.length > PICTURES_LIMITS.images) return null;
  return images.every((use) => imageUseOf(use) !== null) ? (value as PicturesContent) : null;
}

function linksOfJson(value: Json): LinksContent | null {
  if (!onlyKeys(value, ["kind", "title", "show", "items"])) return null;
  const { title, show, items } = value;
  if (!optionalString(title, LINKS_LIMITS.title.bytes) || !known(LINKS_SHOWS, show)) return null;
  if (!Array.isArray(items) || items.length > LINKS_LIMITS.items) return null;
  return items.every((item) => linkItemOf(item) !== null) ? (value as LinksContent) : null;
}

/**
 * A card's content as the save form carries it (JSON), or null when it is not one the API would take as a whole (an
 * unknown key, kind, show, icon, button type, preset or crop aspect value, a field of the wrong type, a list over its
 * limit, a string over the API schema's length, or a crop number outside its range) or not one the editor makes: an address that is not http or https, or an email
 * that is not one plain address, which the action refuses before the API is called. Grapheme and byte limits the API
 * answers card by card.
 */
export function parseContent(json: string): ItemContent | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  switch (value.kind) {
    case "links":
      return linksOfJson(value);
    case "contact":
      return contactOfJson(value);
    case "skills":
      return skillsOfJson(value);
    case "projects":
      return projectsOfJson(value);
    case "code":
      return codeOfJson(value);
    case "article":
      return articleOfJson(value);
    case "pictures":
      return picturesOfJson(value);
    default:
      return null;
  }
}
