// robots.txt and the sitemap, built per request from the members' own Search and AI choices (routes/robots.txt,
// routes/sitemap.xml). Apart from seo.ts, which server.ts loads at start, so the image's runtime stage stays without
// the profile and account modules these need.
import { profilePath } from "../profile/path.ts";
import type { ListedMember } from "./accounts/index.ts";
import { absolutePath, isSearchVisible, PUBLIC_PAGES, type SearchConfig } from "./seo.ts";

const escapeXml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

// What we ask crawlers (Undefined6799/unset ADR 0062, rewritten here). robots.txt follows RFC 9309
// (https://www.rfc-editor.org/rfc/rfc9309.html): a crawler obeys the group naming its product token, matched
// case-insensitively, else the `*` group (2.2.1); the most specific (longest) matching rule wins and an equal Allow
// beats a Disallow (2.2.2); `$` ends a pattern (2.2.3); a crawler must read at least 500 KiB (2.5); and a 5xx answer
// means "disallow everything" until it can read the file again (2.3.1.4). A line only asks: it binds crawlers that
// honour robots.txt and that we name. Tokens as ADR 0062 lists them, each re-read on its vendor's page on 2026-12-02
// (the list is unchanged; OpenAI's page also names OAI-AdsBot, which reads only submitted ad pages and is not named):
// - AI training, blocked on the whole site with no member switch: GPTBot (developers.openai.com/api/docs/bots),
//   ClaudeBot (support.claude.com/en/articles/8896518), Google-Extended
//   (developers.google.com/search/docs/crawling-indexing/google-common-crawlers, a control token only: Google crawls
//   with its usual agents and reads it to decide use), Applebot-Extended
//   (support.apple.com/en-us/119829), meta-externalagent (developers.facebook.com/docs/sharing/webmasters/web-crawlers),
//   Amazonbot (developer.amazon.com/amazonbot), CCBot (commoncrawl.org/ccbot) and AI2Bot (allenai.org/crawler, which
//   does not say it reads robots.txt). Cohere and ByteDance published no page naming a token when ADR 0062 searched
//   (2026-11-19; not searched again), so none is guessed.
// - AI search, per member: OAI-SearchBot, PerplexityBot (docs.perplexity.ai/guides/bots), Claude-SearchBot,
//   meta-webindexer and Amzn-SearchBot, from the same pages. Unnamed, each would follow `*`'s `Allow: /` (Amazon says
//   so for Amzn-SearchBot); named, each reads only the profiles whose members allowed it.
// - Search engines are not named: they read each page's noindex (seo.svelte, hooks.server.ts X-Robots-Tag), so they
//   must be let in to see it. Fetchers a person triggers (ChatGPT-User, Perplexity-User, Claude-User,
//   meta-externalfetcher, Amzn-User) say robots.txt may not apply to them, so they are not named either.
// A new token is a change here with its vendor page cited.

export const TRAINING_CRAWLERS = [
  "GPTBot",
  "ClaudeBot",
  "Google-Extended",
  "Applebot-Extended",
  "meta-externalagent",
  "Amazonbot",
  "CCBot",
  "AI2Bot",
] as const;
export const AI_SEARCH_CRAWLERS = [
  "OAI-SearchBot",
  "PerplexityBot",
  "Claude-SearchBot",
  "meta-webindexer",
  "Amzn-SearchBot",
] as const;
/** AI search Allow lines at most; the byte budget below may keep fewer. The API caps its list the same. */
export const MAX_AI_SEARCH_LINES = 10_000;
/** Under RFC 9309's 500 KiB, so a crawler that stops there still read every rule before the member lines. */
const ROBOTS_BYTE_BUDGET = 450 * 1024;
/** URLs in one sitemap file (https://www.sitemaps.org/protocol.html: "no more than 50,000 URLs"). */
export const MAX_SITEMAP_URLS = 50_000;

/** A profile path that may go into robots.txt or a sitemap: `/@` and DID or handle characters, nothing a rule reads. */
const SAFE_PROFILE_PATH = /^\/@[A-Za-z0-9._:-]+$/;

/**
 * A listed member's public page path, as the page itself is addressed (profilePath: the verified handle, else the
 * DID), or null when it holds anything but DID or handle characters. The API sends a handle only when it verified it.
 */
export function listedPath(member: ListedMember): string | null {
  const path = profilePath(member);
  return SAFE_PROFILE_PATH.test(path) ? path : null;
}

/**
 * The sitemap: the site's fixed public pages and the profiles whose members let search engines list them, while
 * search listing is on for the whole site; empty otherwise.
 */
export function sitemap(config: SearchConfig, members: readonly ListedMember[] = []): string {
  if (config.SEARCH_LISTING !== "on") {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>\n`;
  }
  const fixed = PUBLIC_PAGES.filter((page) => isSearchVisible(page, config)).map((page) => page.path);
  const profiles = members.flatMap((member) => listedPath(member) ?? []);
  const entries = [...fixed, ...profiles]
    .slice(0, MAX_SITEMAP_URLS)
    .map((path) => `<url><loc>${escapeXml(absolutePath(config.PUBLIC_ORIGIN, path))}</loc></url>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>\n`;
}

/**
 * robots.txt. With search listing off for the whole site (staging), every crawler is refused every path and no member
 * is read. On: training refused everywhere; everyone else may fetch every page, which says noindex until its member
 * says otherwise; the AI search crawlers refused every profile but those whose members allowed it, each `$`-anchored so
 * `/@ann` never allows `/@anna`. Member lines come last, within the byte budget: a crawler that stops reading early
 * misses some members, never a denial.
 */
export function robots(config: SearchConfig, aiSearch: readonly ListedMember[] = []): string {
  if (config.SEARCH_LISTING !== "on") return "User-agent: *\nDisallow: /\n";
  const lines = [
    "# unset.sh: AI training is not allowed anywhere on this site. We ask each training crawler below by name.",
    ...TRAINING_CRAWLERS.map((token) => `User-agent: ${token}`),
    "Disallow: /",
    "",
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${absolutePath(config.PUBLIC_ORIGIN, "/sitemap.xml")}`,
    "",
    "# AI search may show only the profiles whose members allowed it.",
    ...AI_SEARCH_CRAWLERS.map((token) => `User-agent: ${token}`),
    "Disallow: /@",
  ];
  let bytes = Buffer.byteLength(`${lines.join("\n")}\n`);
  let allowed = 0;
  for (const member of aiSearch) {
    if (allowed === MAX_AI_SEARCH_LINES) break;
    const path = listedPath(member);
    if (path === null) continue;
    const line = `Allow: ${path}$`;
    // SAFE_PROFILE_PATH keeps the line ASCII, so its length is its bytes.
    if (bytes + line.length + 1 > ROBOTS_BYTE_BUDGET) break;
    lines.push(line);
    bytes += line.length + 1;
    allowed += 1;
  }
  return `${lines.join("\n")}\n`;
}
