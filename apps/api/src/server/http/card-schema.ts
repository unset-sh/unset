import { t } from "elysia";
import {
  CONTACT_PRESETS,
  FRAMED_SURFACES,
  LINK_ICONS,
  LINKS_SHOW,
  PICTURES_SHOW,
  PROJECTS_SHOW,
  SELF_LABELS,
  SURFACES,
} from "../../shared/records/card-kinds.ts";
import { closed } from "./schema.ts";

/**
 * Lexicon limits for the card bodies (packages/lexicons/lexicons/sh/unset/card/*.json, embed/defs.json). A lexicon
 * maxLength counts UTF-8 bytes, never fewer than UTF-16 code units, so it bounds a string's length here too.
 */
const Uri = t.String({ minLength: 1, maxLength: 2000 });
const Crop = closed({
  aspect: t.UnionEnum(["1:1", "2:1", "1:2"]),
  x: t.Integer({ minimum: 0, maximum: 9999 }),
  y: t.Integer({ minimum: 0, maximum: 9999 }),
  width: t.Integer({ minimum: 1, maximum: 10000 }),
  height: t.Integer({ minimum: 1, maximum: 10000 }),
});
/** One use of a library image (sh.unset.embed.defs#imageRef): the strong ref, alt text and a crop. No image URL yet. */
const ImageUse = closed({
  image: closed({ uri: t.String({ minLength: 1, maxLength: 8192 }), cid: t.String({ minLength: 1, maxLength: 256 }) }),
  alt: t.String({ maxLength: 6000 }),
  crop: t.Optional(Crop),
});
/**
 * A content write's image use (src/server/http/document-schema.ts): a library image, or a draft from `POST /me/images`, by its
 * id, that the save publishes to the member's PDS as a library image.
 */
export const ImageWrite = t.Union([
  ImageUse,
  closed({ draft: t.String({ format: "uuid" }), alt: t.String({ maxLength: 6000 }), crop: t.Optional(Crop) }),
]);
/** The image use schemas a card body takes: ImageUse to read, ImageWrite in a content write. */
type ImageSchema = typeof ImageUse | typeof ImageWrite;
const Images = t.Array(ImageUse, { maxItems: 100 });
/** The card's self-labels (sh.unset.card `labels`): what its pictures show that a viewer may want blurred or hidden. */
const Labels = t.Optional(t.Array(t.UnionEnum(SELF_LABELS), { maxItems: SELF_LABELS.length, uniqueItems: true }));
const Surface = t.Optional(t.UnionEnum(SURFACES));
/** Pictures, code and embeds are never filled: a filled, absent or unknown surface arrives as outlined. */
const FramedSurface = t.UnionEnum(FRAMED_SURFACES);

/**
 * A links card's body (sh.unset.card.links) without its surface; `least` items at least. The owner's content write
 * (src/server/http/document-schema.ts) takes it too.
 */
export const linksFields = (least: number) => ({
  title: t.Optional(t.String({ maxLength: 1000 })),
  show: t.Optional(t.UnionEnum(LINKS_SHOW)),
  items: t.Array(
    closed({
      uri: Uri,
      label: t.Optional(t.String({ maxLength: 1000 })),
      description: t.Optional(t.String({ maxLength: 2000 })),
      icon: t.Optional(t.UnionEnum(LINK_ICONS)),
    }),
    { minItems: least, maxItems: 20 },
  ),
});
/** A contact card's body (sh.unset.card.contact) without its surface, as `linksFields` is. */
export const contactFields = {
  heading: t.Optional(t.String({ maxLength: 1200 })),
  text: t.Optional(t.String({ maxLength: 4000 })),
  buttons: t.Array(
    t.Union([
      closed({
        type: t.Literal("link"),
        uri: Uri,
        preset: t.Optional(t.UnionEnum(CONTACT_PRESETS)),
        label: t.Optional(t.String({ maxLength: 400 })),
      }),
      closed({
        type: t.Literal("email"),
        address: t.String({ maxLength: 254 }),
        label: t.Optional(t.String({ maxLength: 400 })),
      }),
    ]),
    { maxItems: 5 },
  ),
};

/**
 * A pictures card's body (sh.unset.card.pictures) without its surface, as `linksFields` is; `use` is each image use's
 * schema, ImageWrite in a content write.
 */
export const picturesFields = <U extends ImageSchema = typeof ImageUse>(least: number, use: U = ImageUse as U) => ({
  images: t.Array(use, { minItems: least, maxItems: 100 }),
  show: t.Optional(t.UnionEnum(PICTURES_SHOW)),
  labels: Labels,
});
/** A code card's body (sh.unset.card.code) without its surface, as `linksFields` is. */
export const codeFields = (least: number) => ({
  fileName: t.Optional(t.String({ maxLength: 400 })),
  language: t.Optional(t.String({ maxLength: 32 })),
  text: t.String({ minLength: least, maxLength: 40_000 }),
});
/** A projects card's body (sh.unset.card.projects) without its surface, as `picturesFields` is. */
export const projectsFields = <U extends ImageSchema = typeof ImageUse>(least: number, use: U = ImageUse as U) => ({
  title: t.Optional(t.String({ maxLength: 1000 })),
  show: t.Optional(t.UnionEnum(PROJECTS_SHOW)),
  items: t.Array(
    closed({
      title: t.String({ maxLength: 1200 }),
      tag: t.Optional(t.String({ maxLength: 400 })),
      description: t.Optional(t.String({ maxLength: 3000 })),
      uri: t.Optional(Uri),
      image: t.Optional(use),
    }),
    { minItems: least, maxItems: 15 },
  ),
  labels: Labels,
});
/** A skills card's body (sh.unset.card.skills) without its surface, as `linksFields` is. */
export const skillsFields = (least: number) => ({
  items: t.Array(t.String({ maxLength: 400 }), { minItems: least, maxItems: 30 }),
});
/** An article card's body (sh.unset.card.article) without its surface; `use` as in `picturesFields`. */
export const articleFields = <U extends ImageSchema = typeof ImageUse>(use: U = ImageUse as U) => ({
  uri: Uri,
  title: t.String({ maxLength: 2000 }),
  description: t.Optional(t.String({ maxLength: 3000 })),
  cover: t.Optional(use),
  publishedAt: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
  labels: Labels,
});

/** An embed card's body (sh.unset.card.embed) without its surface. */
export const embedFields = {
  uri: Uri,
  title: t.Optional(t.String({ maxLength: 2000 })),
};

/**
 * One card as a reader shows it, by `kind` (the content's lexicon type, named for web), with `placed`'s fields on
 * every kind: the layout on a public page, and the record key and CID too for the owner (src/server/http/document-schema.ts).
 * A kind this version does not know is not sent here. A card with nothing to show is not sent to a reader; the owner's
 * editor gets it (`keepEmpty`), so its lists and text may be empty there. Links are http or https only; email
 * addresses are as published, for the reader to check before building a mailto link.
 */
export const cardSchema = <P extends Parameters<typeof t.Object>[0]>(
  placed: P,
  { keepEmpty }: { readonly keepEmpty: boolean },
) => {
  const least = keepEmpty ? 0 : 1;
  return t.Union([
    closed({
      kind: t.Literal("text"),
      ...placed,
      surface: Surface,
      text: t.String({ minLength: least, maxLength: 80_000 }),
      images: t.Optional(Images),
    }),
    closed({ kind: t.Literal("pictures"), ...placed, surface: FramedSurface, ...picturesFields(least) }),
    closed({ kind: t.Literal("links"), ...placed, surface: Surface, ...linksFields(least) }),
    closed({ kind: t.Literal("contact"), ...placed, surface: Surface, ...contactFields }),
    closed({ kind: t.Literal("code"), ...placed, surface: FramedSurface, ...codeFields(least) }),
    closed({ kind: t.Literal("projects"), ...placed, surface: Surface, ...projectsFields(least) }),
    closed({ kind: t.Literal("skills"), ...placed, surface: Surface, ...skillsFields(least) }),
    closed({ kind: t.Literal("article"), ...placed, surface: Surface, ...articleFields() }),
    closed({ kind: t.Literal("embed"), ...placed, surface: FramedSurface, ...embedFields }),
  ]);
};
