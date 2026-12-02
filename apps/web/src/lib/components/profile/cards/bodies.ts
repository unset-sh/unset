// What the card bodies decide before they draw: which display a card's size and `show` give, the icon and label of a
// link, a mailto address the reader trusts, how many skills fit, and an article's date. The displays follow the design
// review's interactive mockup (`body`, Alex 2026-12-01); the defaults are the lexicon's (`show` absent or unknown is
// carousel, list or full, packages/lexicons/lexicons/sh/unset/card/*.json).

import type { CardSize } from "@unset-sh/card-grid";
import type { CardOf, ContactButton, LinkIconName, LinkItem } from "#lib/card-board/cards.ts";
import { isPlainAddress, type PicturesContent } from "#lib/card-board/content.ts";
import type { IconName } from "#lib/components/icon/index.js";

/** How a pictures card shows its pictures at `size`: one cell shows the first picture alone. */
export function picturesShow(
  card: Pick<PicturesContent, "images" | "show">,
  size: CardSize,
): "one" | "carousel" | "mosaic" {
  if ((size.w === 1 && size.h === 1) || card.images.length === 1) return "one";
  return card.show ?? "carousel";
}

/** How a links card shows its links at `size`: one cell has room for icons only. */
export const linksShow = (card: CardOf<"links">, size: CardSize): "list" | "icons" =>
  size.w === 1 && size.h === 1 ? "icons" : (card.show ?? "list");

/**
 * Brand's drawing for each link icon name. Tangled's logo is brand's pinned Simple Icons drawing; Leaflet has none
 * (Simple Icons' "leaflet" is the mapping library, not leaflet.pub), so it draws as a website until brand has one.
 */
const LINK_ICONS: Record<LinkIconName, IconName> = {
  website: "tabler:world",
  email: "tabler:mail",
  link: "link",
  bluesky: "tabler:brand-bluesky",
  github: "tabler:brand-github",
  tangled: "simple:tangled",
  leaflet: "tabler:world",
  mastodon: "tabler:brand-mastodon",
  matrix: "tabler:brand-matrix",
};

/** The sites an automatic icon recognises by host name, as the mockup's `autoIcon` does. */
const SITES: readonly (readonly [string, LinkIconName])[] = [
  ["bsky.app", "bluesky"],
  ["github.com", "github"],
  ["tangled.sh", "tangled"],
  ["tangled.org", "tangled"],
  ["leaflet.pub", "leaflet"],
  ["matrix.to", "matrix"],
];

const hostOf = (uri: string): string | undefined => URL.parse(uri)?.hostname.replace(/^www\./, "");

/** The name a link's icon is drawn from: the one it chose, or one its address suggests. */
export function linkIconName(uri: string, chosen?: LinkIconName): LinkIconName {
  if (chosen !== undefined) return chosen;
  const host = hostOf(uri);
  if (host === undefined) return "website";
  const site = SITES.find(([domain]) => host === domain || host.endsWith(`.${domain}`));
  if (site !== undefined) return site[1];
  return host.split(".").includes("mastodon") ? "mastodon" : "website";
}

export const linkIcon = (item: LinkItem): IconName => LINK_ICONS[linkIconName(item.uri, item.icon)];

/** What a link says: its label, or its address's host. */
export const linkLabel = (item: LinkItem): string => item.label ?? hostOf(item.uri) ?? item.uri;

/**
 * A mailto link for a published address, or undefined when the address could add anything to the link but itself (a
 * second recipient, a subject, a body): one plain address (content.ts isPlainAddress), which the editor also requires.
 */
export const mailtoHref = (address: string): string | undefined =>
  isPlainAddress(address) ? `mailto:${address}` : undefined;

/** Each contact preset's own words and icon. */
export const PRESETS = {
  "book-call": { label: "Book a call", icon: "tabler:calendar" },
  hire: { label: "Hire me", icon: "tabler:mail" },
  subscribe: { label: "Subscribe", icon: "tabler:bell" },
} as const satisfies Record<string, { label: string; icon: IconName }>;

/** A contact button's words and icon: its own label, else its preset's, else its address. */
export function contactButton(button: ContactButton): { label: string; icon: IconName } {
  if (button.type === "email") return { label: button.label ?? "Email me", icon: "tabler:mail" };
  const preset = button.preset === undefined ? undefined : PRESETS[button.preset];
  return {
    label: button.label ?? preset?.label ?? linkLabel({ uri: button.uri }),
    icon: preset?.icon ?? linkIcon({ uri: button.uri }),
  };
}

/** The skills shown at `size` before the rest fold into "+N", as the mockup counts them. */
export function skillsShown(count: number, size: CardSize): number {
  const room = size.w === 1 && size.h === 1 ? 2 : size.w === 2 || size.h === 2 ? 4 : 6;
  return count > room ? room : count;
}

/**
 * An article's date as the page shows it ("30 Nov 2026"), in UTC so the server and the browser draw the same, or
 * undefined when it is not a date.
 */
export function publishedDay(publishedAt: string | undefined): string | undefined {
  if (publishedAt === undefined) return undefined;
  const date = new Date(publishedAt);
  if (Number.isNaN(date.getTime())) return undefined;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

/**
 * The id of the page's one visually hidden note, "Opens in a new tab.", which every link a card opens in a new tab
 * names with aria-describedby (WCAG 2.2 G201), so an icon-only link with its own aria-label says it too. The page that
 * draws the cards renders the note once.
 */
export const NEW_TAB_NOTE = "new-tab-note";

/** The host an article lives on, as its card names it. */
export const articleHost = (uri: string): string => hostOf(uri) ?? uri;
