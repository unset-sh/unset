// robots.txt and the sitemap, built per request from the members' own Search and AI choices (routes/robots.txt,
// routes/sitemap.xml). Apart from seo.ts, which server.ts loads at start, so the image's runtime stage stays without
// the profile and account modules these need.
import { profilePath } from "../profile/path.ts";
import type { ListedMember } from "./accounts/index.ts";
import { absolutePath, isSearchVisible, PUBLIC_PAGES, type SearchConfig } from "./seo.ts";

const escapeXml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

// What we ask crawlers: robots.txt per RFC 9309, which only binds crawlers that honour it. The tokens named for AI
// training and AI search, and the reasons the others are left out, are in apps/web/docs/site/running.md.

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
/** URLs in one sitemap file. */
export const MAX_SITEMAP_URLS = 50_000;

/** A profile path that may go into robots.txt or a sitemap: `/@` and DID or handle characters, nothing a rule reads. */
const SAFE_PROFILE_PATH = /^\/@[A-Za-z0-9._:-]+$/;

/** A listed member's public page path (the verified handle, else the DID), or null when it holds anything but DID or handle characters. */
export function listedPath(member: ListedMember): string | null {
  const path = profilePath(member);
  return SAFE_PROFILE_PATH.test(path) ? path : null;
}

/** The sitemap: the fixed public pages and the profiles whose members let search engines list them; empty while listing is off. */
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
 * robots.txt. With listing off (staging) every crawler is refused every path. On: training is refused everywhere,
 * everyone else may fetch every page, and the AI search crawlers are refused every profile but those whose members
 * allowed it, each `$`-anchored. Member lines come last within the byte budget, so an early stop misses members, never a denial.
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
