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

export {
  /** @public Retained at the existing entry point for compatibility. */
  type LinkFields,
  linkFields,
  linkErrors,
  linkOf,
  /** @public Retained at the existing entry point for compatibility. */
  type ButtonFields,
  buttonFields,
  buttonErrors,
  buttonOf,
  skillError,
  type ProjectFields,
  projectFields,
  projectErrors,
  projectOf,
  type CodeFields,
  codeFields,
  codeErrors,
  codeOf,
  type ArticleFields,
  articleFields,
  articleErrors,
  articleOf,
  type EmbedFields,
  embedFields,
  embedErrors,
  embedOf,
  altError,
} from "./content-forms.ts";

export { withAlt, withCrop, draftUse, publishedDrafts, withPublished } from "./content-images.ts";
export { parseContent } from "./content-json.ts";

export {
  /** @public Retained at the existing entry point for compatibility. */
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
  type EmbedContent,
  type PicturesContent,
  type ItemContent,
  /** @public Retained at the existing entry point for compatibility. */
  type TextLimit,
  LINKS_LIMITS,
  CONTACT_LIMITS,
  SKILLS_LIMITS,
  PROJECTS_LIMITS,
  CODE_LIMITS,
  ARTICLE_LIMITS,
  EMBED_LIMITS,
  PICTURES_LIMITS,
  /** @public Retained at the existing entry point for compatibility. */
  PICTURES_SHOWS,
  /** @public Retained at the existing entry point for compatibility. */
  PROJECTS_SHOWS,
  CONTACT_PRESETS,
  LINK_ICON_NAMES,
  /** @public Retained at the existing entry point for compatibility. */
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
