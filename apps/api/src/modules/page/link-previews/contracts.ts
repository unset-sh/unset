// What the link preview route calls: one read of an article's page and its picture (libs/link-preview). No Elysia here.

/** The lexicon's limits for an article card (packages/lexicons/lexicons/sh/unset/card/article.json), which a preview is cut to. */
export const ARTICLE_TITLE = { graphemes: 200, units: 2000 };
export const ARTICLE_DESCRIPTION = { graphemes: 300, units: 3000 };
/** sh.unset.embed.defs#imageRef alt. */
export const ARTICLE_PICTURE_ALT = { graphemes: 2000, units: 6000 };
/** The longest address an article card holds. */
export const ARTICLE_URI_LENGTH = 2000;

export type LinkPreview = {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly publishedAt?: string | undefined;
  readonly picture?:
    | {
        readonly type: string;
        readonly bytes: Uint8Array;
        readonly alt?: string;
      }
    | undefined;
};

/** The page could not be reached (worth trying later), or answered with nothing a card can use. */
export type LinkPreviewRead =
  | { readonly ok: true; readonly preview: LinkPreview }
  | { readonly ok: false; readonly reason: "unavailable" | "unreadable" };

/** `signal`: the member has left, so nobody waits for the answer. */
export type LinkPreviewPort = (uri: string, signal: AbortSignal) => Promise<LinkPreviewRead>;
