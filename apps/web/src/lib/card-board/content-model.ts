import { graphemeCount } from "#lib/profile-limits.ts";
import type { CardOf, Crop, ImageUse, LinkIconName, OwnedBody, ProjectItem } from "./cards.ts";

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

/** An embed card's content: what a save sends for it. */
export type EmbedContent = Omit<CardOf<"embed">, "surface" | "layout">;

/** A pictures card's content: what a save sends for it. */
export type PicturesContent = Omit<CardOf<"pictures">, "surface" | "layout" | "images"> & {
  readonly images: readonly ImageWrite[];
};

/** The content of a card the editor changes in place: its items, a code card's file, or an article's words. */
export type ItemContent =
  | LinksContent
  | ContactContent
  | SkillsContent
  | ProjectsContent
  | PicturesContent
  | CodeContent
  | ArticleContent
  | EmbedContent;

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

/** The lexicon's limits for an embed card (embed.json). */
export const EMBED_LIMITS = {
  uri: { bytes: 2000 },
  title: { graphemes: 200, bytes: 2000 },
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
    case "article":
    case "embed": {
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
