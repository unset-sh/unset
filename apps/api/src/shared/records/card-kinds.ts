// What a reader is given for one sh.unset.card: kind, surface and body, from a record the lexicon already validated.
// The kind is this app's name for the content's $type. A link whose scheme is not http or https is dropped, and a card
// with nothing to show is hidden, as sh.unset.card says.
import { SURFACES, type Surface } from "@unset-sh/card-grid";
import { sh } from "@unset-sh/lexicons";
import { type ImageUse, imageUses, markdownImageDestinations, parseDocument } from "./document.ts";

/** The string literals of a lexicon string type, without its open `UnknownString` member. */
export type KnownValues<T> = T extends string ? (string extends T ? never : T) : never;

export { SURFACES, type Surface };

/** The board's surfaces, checked against sh.unset.card `surface`'s knownValues; absent or unknown is drawn filled. */
SURFACES satisfies readonly KnownValues<sh.unset.card.Main["surface"]>[];
/** Pictures and code have no filled surface: readers draw filled as outlined (sh.unset.card `surface`). */
export const FRAMED_SURFACES = ["outlined", "plain"] as const satisfies readonly Surface[];
export type FramedSurface = (typeof FRAMED_SURFACES)[number];

/** The self-labels a card may carry, as other atproto apps name them (com.atproto.label.defs#selfLabel). */
export const SELF_LABELS = ["nudity", "sexual", "porn", "graphic-media"] as const;
export type SelfLabel = (typeof SELF_LABELS)[number];
SELF_LABELS satisfies readonly KnownValues<NonNullable<sh.unset.card.Main["labels"]>[number]>[];

/** The known values among stored labels, each once in SELF_LABELS order, or undefined for none. */
export function selfLabels(stored: readonly string[] | undefined): SelfLabel[] | undefined {
  const known = SELF_LABELS.filter((label) => stored?.includes(label));
  return known.length === 0 ? undefined : known;
}

export const PICTURES_SHOW = ["one", "carousel", "mosaic"] as const satisfies readonly KnownValues<
  sh.unset.card.pictures.Main["show"]
>[];
export const LINKS_SHOW = ["list", "icons"] as const satisfies readonly KnownValues<sh.unset.card.links.Main["show"]>[];
export const LINK_ICONS = [
  "website",
  "email",
  "link",
  "bluesky",
  "github",
  "tangled",
  "leaflet",
  "mastodon",
  "matrix",
] as const satisfies readonly KnownValues<sh.unset.card.links.Link["icon"]>[];
export const CONTACT_PRESETS = ["book-call", "hire", "subscribe"] as const satisfies readonly KnownValues<
  sh.unset.card.contact.Link["preset"]
>[];
export const PROJECTS_SHOW = ["full", "titles"] as const satisfies readonly KnownValues<
  sh.unset.card.projects.Main["show"]
>[];

export type LinkItem = {
  readonly uri: string;
  readonly label?: string;
  readonly description?: string;
  readonly icon?: (typeof LINK_ICONS)[number];
};
export type ContactButton =
  | {
      readonly type: "link";
      readonly uri: string;
      readonly preset?: (typeof CONTACT_PRESETS)[number];
      readonly label?: string;
    }
  | { readonly type: "email"; readonly address: string; readonly label?: string };
export type ProjectItem = {
  readonly title: string;
  readonly tag?: string;
  readonly description?: string;
  readonly uri?: string;
  readonly image?: ImageUse;
};

/** A card's body by kind. Surface is per kind (pictures and code never carry filled); the arrays are fresh copies. */
export type CardBody =
  | { readonly kind: "text"; readonly surface?: Surface; readonly text: string; readonly images?: ImageUse[] }
  | {
      readonly kind: "pictures";
      readonly surface: FramedSurface;
      readonly images: ImageUse[];
      readonly show?: (typeof PICTURES_SHOW)[number];
      readonly labels?: SelfLabel[];
    }
  | {
      readonly kind: "links";
      readonly surface?: Surface;
      readonly title?: string;
      readonly show?: (typeof LINKS_SHOW)[number];
      readonly items: LinkItem[];
    }
  | {
      readonly kind: "contact";
      readonly surface?: Surface;
      readonly heading?: string;
      readonly text?: string;
      readonly buttons: ContactButton[];
    }
  | {
      readonly kind: "code";
      readonly surface: FramedSurface;
      readonly fileName?: string;
      readonly language?: string;
      readonly text: string;
    }
  | {
      readonly kind: "projects";
      readonly surface?: Surface;
      readonly title?: string;
      readonly show?: (typeof PROJECTS_SHOW)[number];
      readonly items: ProjectItem[];
      readonly labels?: SelfLabel[];
    }
  | { readonly kind: "skills"; readonly surface?: Surface; readonly items: string[] }
  | {
      readonly kind: "article";
      readonly surface?: Surface;
      readonly uri: string;
      readonly title: string;
      readonly description?: string;
      readonly cover?: ImageUse;
      readonly publishedAt?: string;
      readonly labels?: SelfLabel[];
    }
  | { readonly kind: "embed"; readonly surface: FramedSurface; readonly uri: string; readonly title?: string };

const known = <T extends string>(values: readonly T[], value: string | undefined): T | undefined =>
  values.find((candidate) => candidate === value);

/** The address when its scheme is http or https; readers ignore any other (the lexicon's `uri` descriptions). */
export function webAddress(uri: string | undefined): string | undefined {
  const protocol = uri === undefined ? undefined : URL.parse(uri)?.protocol;
  return protocol === "http:" || protocol === "https:" ? uri : undefined;
}

/** One image use with only its lexicon fields, or undefined when absent. */
const imageUse = (ref: sh.unset.embed.defs.ImageRef | undefined): ImageUse | undefined =>
  ref === undefined ? undefined : imageUses([ref])?.[0];

const linkItem = (link: sh.unset.card.links.Link): LinkItem | undefined => {
  const uri = webAddress(link.uri);
  if (uri === undefined) return undefined;
  const icon = known(LINK_ICONS, link.icon);
  return {
    uri,
    ...(link.label === undefined ? {} : { label: link.label }),
    ...(link.description === undefined ? {} : { description: link.description }),
    ...(icon === undefined ? {} : { icon }),
  };
};

const contactButton = (button: sh.unset.card.contact.Main["buttons"][number]): ContactButton | undefined => {
  if (sh.unset.card.contact.email.$isTypeOf(button)) {
    return { type: "email", address: button.address, ...(button.label === undefined ? {} : { label: button.label }) };
  }
  if (!sh.unset.card.contact.link.$isTypeOf(button)) return undefined;
  const uri = webAddress(button.uri);
  if (uri === undefined) return undefined;
  const preset = known(CONTACT_PRESETS, button.preset);
  return {
    type: "link",
    uri,
    ...(preset === undefined ? {} : { preset }),
    ...(button.label === undefined ? {} : { label: button.label }),
  };
};

const projectItem = (item: sh.unset.card.projects.Item): ProjectItem => {
  const uri = webAddress(item.uri);
  const image = imageUse(item.image);
  return {
    title: item.title,
    ...(item.tag === undefined ? {} : { tag: item.tag }),
    ...(item.description === undefined ? {} : { description: item.description }),
    ...(uri === undefined ? {} : { uri }),
    ...(image === undefined ? {} : { image }),
  };
};

const present = <T>(items: readonly (T | undefined)[]): T[] => items.filter((item) => item !== undefined);

type CardRecord = {
  readonly content: sh.unset.card.Main["content"];
  readonly surface?: string | undefined;
  readonly labels?: readonly string[] | undefined;
};

/** The body a reader shows for a validated card, or undefined for an unknown kind or a card with nothing to show. */
export function cardBody(record: CardRecord): CardBody | undefined {
  const body = bodyOf(record, false);
  return typeof body === "string" ? undefined : body;
}

/**
 * A card the owner's editor cannot show: an unknown kind, or a known kind with a broken body. The owner sees it to
 * place or delete it.
 */
export type UnknownCard = { readonly kind: "unknown"; readonly surface?: Surface };

/**
 * The body the owner's editor shows for a validated card, empty cards included so they can be filled or deleted. An
 * unknown kind or a broken card is `unknown` and keeps its place.
 */
export function ownerCardBody(record: CardRecord): CardBody | UnknownCard {
  const body = bodyOf(record, true);
  if (typeof body !== "string") return body;
  const surface = known(SURFACES, record.surface);
  return { kind: "unknown", ...(surface === undefined ? {} : { surface }) };
}

/** One mapping for both readers: `keepEmpty` keeps a card with nothing to show. */
function bodyOf(record: CardRecord, keepEmpty: boolean): CardBody | "hidden" | "unknown" {
  const { content } = record;
  const surface = known(SURFACES, record.surface);
  const styled = surface === undefined ? {} : { surface };
  const empty = (none: boolean) => none && !keepEmpty;
  // Absent, unknown and filled all draw as filled, which pictures and code show outlined.
  const framed: FramedSurface = surface === "plain" ? "plain" : "outlined";
  const labels = selfLabels(record.labels);
  const marked = labels === undefined ? {} : { labels };
  if (sh.unset.md.defs.document.$isTypeOf(content)) {
    const parsed = parseDocument(content);
    if (!parsed.ok || empty(parsed.document.text.trim() === "")) return "hidden";
    const { text, images } = parsed.document;
    const words = { kind: "text", ...styled, text } as const;
    if (images === undefined) return words;
    // One the document lists and its words do not show is no picture of the card (card-pictures.ts `shownImages`). The
    // owner's editor has it, for a save to take away.
    const shown = keepEmpty ? undefined : new Set(markdownImageDestinations(text));
    return { ...words, images: images.filter(({ image }) => shown?.has(image.uri) ?? true) };
  }
  if (sh.unset.card.pictures.$isTypeOf(content)) {
    const images = imageUses(content.images);
    if (images === undefined || empty(images.length === 0)) return "hidden";
    const show = known(PICTURES_SHOW, content.show);
    return {
      kind: "pictures",
      surface: framed,
      images: [...images],
      ...(show === undefined ? {} : { show }),
      ...marked,
    };
  }
  if (sh.unset.card.links.$isTypeOf(content)) {
    const items = present(content.items.map(linkItem));
    if (empty(items.length === 0)) return "hidden";
    const show = known(LINKS_SHOW, content.show);
    return {
      kind: "links",
      ...styled,
      ...(content.title === undefined ? {} : { title: content.title }),
      ...(show === undefined ? {} : { show }),
      items,
    };
  }
  if (sh.unset.card.contact.$isTypeOf(content)) {
    const buttons = present(content.buttons.map(contactButton));
    if (empty(buttons.length === 0 && content.heading === undefined && content.text === undefined)) return "hidden";
    return {
      kind: "contact",
      ...styled,
      ...(content.heading === undefined ? {} : { heading: content.heading }),
      ...(content.text === undefined ? {} : { text: content.text }),
      buttons,
    };
  }
  if (sh.unset.card.code.$isTypeOf(content)) {
    if (empty(content.text.trim() === "")) return "hidden";
    return {
      kind: "code",
      surface: framed,
      ...(content.fileName === undefined ? {} : { fileName: content.fileName }),
      ...(content.language === undefined ? {} : { language: content.language }),
      text: content.text,
    };
  }
  if (sh.unset.card.projects.$isTypeOf(content)) {
    if (empty(content.items.length === 0)) return "hidden";
    const show = known(PROJECTS_SHOW, content.show);
    return {
      kind: "projects",
      ...styled,
      ...(content.title === undefined ? {} : { title: content.title }),
      ...(show === undefined ? {} : { show }),
      items: content.items.map(projectItem),
      ...marked,
    };
  }
  if (sh.unset.card.skills.$isTypeOf(content)) {
    if (empty(content.items.length === 0)) return "hidden";
    return { kind: "skills", ...styled, items: content.items };
  }
  if (sh.unset.card.article.$isTypeOf(content)) {
    const uri = webAddress(content.uri);
    if (uri === undefined) return "hidden";
    const cover = imageUse(content.cover);
    return {
      kind: "article",
      ...styled,
      uri,
      title: content.title,
      ...(content.description === undefined ? {} : { description: content.description }),
      ...(cover === undefined ? {} : { cover }),
      ...(content.publishedAt === undefined ? {} : { publishedAt: content.publishedAt }),
      ...marked,
    };
  }
  if (sh.unset.card.embed.$isTypeOf(content)) {
    const uri = webAddress(content.uri);
    if (uri === undefined) return "hidden";
    return {
      kind: "embed",
      surface: framed,
      uri,
      ...(content.title === undefined ? {} : { title: content.title }),
    };
  }
  return "unknown";
}
