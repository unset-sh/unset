// Reads what an article's page says about itself (Open Graph, Twitter and plain HTML tags) for a card the member is
// filling in, through the egress guard: the page under the link-page policy, its picture under picture-source, both
// https to public addresses only, under a deadline and byte caps. Bun's HTMLRewriter reads the tags.
import type { LinkPreviewPort, LinkPreviewRead } from "../../modules/page/link-previews/contracts.ts";
import { isUnreachable, linkPage, mediaType, type NetGuard, NetGuardError, pictureSource } from "../egress/index.ts";

const REDIRECTS = 3;
const PAGE_TYPES = ["text/html", "application/xhtml+xml"];
const PICTURE_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/avif"];

/**
 * The most of one tag's text that is read, in code units as the page wrote it. The longest that is shown is a picture's
 * description of 2,000 characters, each of which a page may write as a reference such as `&#x1F600;`.
 */
export const MAX_TAG_TEXT = 20_000;

/** The tags a page names its title, description, day and picture with, as found, before any is chosen. */
export type PageTags = {
  readonly meta: ReadonlyMap<string, string>;
  readonly title: string;
};

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Text with its character references decoded: the named few pages use in titles, and every numeric one. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] !== "#") return NAMED[ref.toLowerCase()] ?? whole;
    const code = ref[1] === "x" || ref[1] === "X" ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const tidy = (text: string): string =>
  decodeEntities(text.trimStart().slice(0, MAX_TAG_TEXT)).replace(/\s+/g, " ").trim();

/** The meta tags and title of `html`, keys lowercased; the first of each wins, as browsers and unfurlers read them. */
export async function pageTags(html: string): Promise<PageTags> {
  const meta = new Map<string, string>();
  let title = "";
  let inTitle = true;
  let named = false;
  await new HTMLRewriter()
    .on("meta", {
      element(element) {
        const key = (
          element.getAttribute("property") ??
          element.getAttribute("name") ??
          element.getAttribute("itemprop") ??
          ""
        ).toLowerCase();
        const content = element.getAttribute("content");
        if (key !== "" && content !== null && !meta.has(key)) meta.set(key, tidy(content));
      },
    })
    .on("title", {
      text(chunk) {
        if (!inTitle) return;
        // Blank text before the first word is left out, or a page of blank titles would fill it.
        if (title.length < MAX_TAG_TEXT) title += (named ? chunk.text : chunk.text.trimStart()).slice(0, MAX_TAG_TEXT);
        named ||= chunk.text.trim() !== "";
        if (chunk.lastInTextNode && named) inTitle = false;
      },
    })
    .transform(new Response(html))
    .text();
  return { meta, title: tidy(title) };
}

const first = (tags: PageTags, keys: readonly string[]): string | undefined =>
  keys.map((key) => tags.meta.get(key)).find((value) => value !== undefined && value !== "");

/** The day a page says it was published, as an RFC 3339 time, or undefined when it names none it can be read as. */
function dayOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/** The picture's address, resolved against the page: https only, as the picture-source policy reaches no other. */
function pictureAddress(value: string | undefined, page: string): string | undefined {
  if (value === undefined || !URL.canParse(value, page)) return undefined;
  const url = new URL(value, page);
  return url.protocol === "https:" ? url.href : undefined;
}

/** What a page says about itself, as a card fills in from it: each field the page names, and its picture's address. */
export function previewOf(tags: PageTags, page: string) {
  return {
    title: first(tags, ["og:title", "twitter:title"]) ?? (tags.title === "" ? undefined : tags.title),
    description: first(tags, ["og:description", "twitter:description", "description"]),
    publishedAt: dayOf(first(tags, ["article:published_time", "og:published_time", "datepublished", "date"])),
    picture: pictureAddress(first(tags, ["og:image:secure_url", "og:image", "og:image:url", "twitter:image"]), page),
    pictureAlt: first(tags, ["og:image:alt", "twitter:image:alt"]),
  };
}

/** The charset a page names in its content type, else in its first bytes, else UTF-8. */
function decoderOf(contentType: string, bytes: Uint8Array): TextDecoder {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
  const label =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label as ConstructorParameters<typeof TextDecoder>[0]);
  } catch {
    return new TextDecoder("utf-8");
  }
}

export function createLinkPreview(options: {
  readonly guard: NetGuard;
  /** For the page and its picture together. */
  readonly timeoutMs: number;
  readonly pageBytes: number;
  readonly pictureBytes: number;
}): LinkPreviewPort {
  const failure = (error: unknown): LinkPreviewRead => {
    if (!(error instanceof NetGuardError)) throw error;
    return {
      ok: false,
      reason: isUnreachable(error) ? "unavailable" : "unreadable",
    };
  };

  async function picture(url: string, signal: AbortSignal, timeoutMs: number) {
    try {
      const response = await options.guard.request(pictureSource, {
        url,
        headers: { accept: PICTURE_TYPES.join(", ") },
        accept: PICTURE_TYPES,
        timeoutMs,
        maxBytes: options.pictureBytes,
        signal,
        redirects: REDIRECTS,
      });
      const type = mediaType(response.headers.get("content-type"));
      if (response.status !== 200 || response.body.byteLength === 0 || !PICTURE_TYPES.includes(type)) return undefined;
      return {
        type: type === "image/jpg" ? "image/jpeg" : type,
        bytes: response.body,
      };
    } catch (error) {
      if (!(error instanceof NetGuardError)) throw error;
      return undefined;
    }
  }

  return async (uri, signal) => {
    const end = performance.now() + options.timeoutMs;
    try {
      const response = await options.guard.request(linkPage, {
        url: uri,
        headers: { accept: PAGE_TYPES.join(", ") },
        accept: PAGE_TYPES,
        timeoutMs: options.timeoutMs,
        maxBytes: options.pageBytes,
        signal,
        redirects: REDIRECTS,
      });
      if (response.status !== 200)
        return {
          ok: false,
          reason: response.status >= 500 ? "unavailable" : "unreadable",
        };
      const html = decoderOf(response.headers.get("content-type") ?? "", response.body).decode(response.body);
      const { picture: address, pictureAlt, ...found } = previewOf(await pageTags(html), uri);
      const drawn =
        address === undefined
          ? undefined
          : await picture(address, signal, Math.max(1, Math.ceil(end - performance.now())));
      const withAlt = drawn === undefined || pictureAlt === undefined ? drawn : { ...drawn, alt: pictureAlt };
      return {
        ok: true,
        preview: {
          ...found,
          ...(withAlt === undefined ? {} : { picture: withAlt }),
        },
      };
    } catch (error) {
      return failure(error);
    }
  };
}
