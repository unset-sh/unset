// What the editor may change inside a card with items, a code card's file or an article's words, and the checks it makes
// before a save sends it. A save sends a card's content whole, every image use included (a draft when added since), and the
// API refuses the whole save for an unknown value or an over-long string, so the editor offers only known values and holds
// each field to the lexicon's limits in graphemes and UTF-8 bytes. See apps/web/docs/site/profile-editor.md.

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
  withLabels,
  movedItem,
  withItem,
  itemField,
  isWebAddress,
  isPlainAddress,
} from "./content-model.ts";
