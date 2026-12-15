import type { ContactButton, LinkItem } from "./cards.ts";
import { SELF_LABELS } from "#lib/image-library/sensitive.ts";
import {
  type ImageWrite,
  type ProjectWrite,
  type LinksContent,
  type ContactContent,
  type SkillsContent,
  type ProjectsContent,
  type CodeContent,
  type ArticleContent,
  type EmbedContent,
  type PicturesContent,
  type ItemContent,
  LINKS_LIMITS,
  CONTACT_LIMITS,
  SKILLS_LIMITS,
  PROJECTS_LIMITS,
  CODE_LIMITS,
  ARTICLE_LIMITS,
  EMBED_LIMITS,
  PICTURES_LIMITS,
  PICTURES_SHOWS,
  PROJECTS_SHOWS,
  CONTACT_PRESETS,
  LINK_ICON_NAMES,
  LINKS_SHOWS,
  isWebAddress,
  isPlainAddress,
} from "./content-model.ts";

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

/** An image use as the API's schema takes it in a save (a library image's `ImageUse`, or a draft by its id), or null. */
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

/** A card's self-labels as the API's schema takes them: known ones, each once. */
const labelsHold = (labels: unknown): boolean =>
  labels === undefined ||
  (Array.isArray(labels) &&
    new Set(labels).size === labels.length &&
    labels.every((label) => (SELF_LABELS as readonly unknown[]).includes(label)));

function projectsOfJson(value: Json): ProjectsContent | null {
  if (!onlyKeys(value, ["kind", "title", "show", "items", "labels"]) || !labelsHold(value.labels)) return null;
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
  if (!onlyKeys(value, ["kind", "uri", "title", "description", "cover", "publishedAt", "labels"])) return null;
  if (!labelsHold(value.labels)) return null;
  const { uri, title, description, cover, publishedAt } = value;
  if (typeof uri !== "string" || !optionalString(uri, ARTICLE_LIMITS.uri.bytes, 1) || !isWebAddress(uri)) return null;
  if (typeof title !== "string" || !optionalString(title, ARTICLE_LIMITS.title.bytes)) return null;
  if (!optionalString(description, ARTICLE_LIMITS.description.bytes)) return null;
  if (!optionalString(publishedAt, ARTICLE_LIMITS.publishedAt.bytes, 1)) return null;
  return cover === undefined || imageUseOf(cover) !== null ? (value as ArticleContent) : null;
}

function embedOfJson(value: Json): EmbedContent | null {
  if (!onlyKeys(value, ["kind", "uri", "title"])) return null;
  const { uri, title } = value;
  if (typeof uri !== "string" || !optionalString(uri, EMBED_LIMITS.uri.bytes, 1) || !isWebAddress(uri)) return null;
  return optionalString(title, EMBED_LIMITS.title.bytes) ? (value as EmbedContent) : null;
}

/** A pictures card's content. A repeated picture, and one not already on the card, are left to the API, which names them (`image_repeat`, `image_new`). */
function picturesOfJson(value: Json): PicturesContent | null {
  if (!onlyKeys(value, ["kind", "images", "show", "labels"]) || !labelsHold(value.labels)) return null;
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
 * A card's content as the save form carries it (JSON), or null when the API would not take it whole (an unknown key,
 * kind or value, a wrong type, a list or string over its limit, a crop out of range) or the editor does not make it
 * (an address that is not http or https, or an email that is not one plain address). Grapheme and byte limits the API answers card by card.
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
    case "embed":
      return embedOfJson(value);
    case "pictures":
      return picturesOfJson(value);
    default:
      return null;
  }
}
