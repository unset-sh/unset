// What the app shell (routes/(app)/+layout.svelte) offers, decided on the server by its layout load: the component only
// draws the lists it is given. Ported from the old app's core shell ("Clean tabs", Alex 2026-11-18;
// Undefined6799/unset@e3645cf interfaces/web/src/routes/+layout.svelte and src/lib/shell.ts).
//
// A visitor gets the menu, the wordmark, search and Sign in; a member also gets Create, Messages, Notifications and
// their account menu (Alex, 2026-11-26). Hiding an entry is only presentation: every route still checks its own
// policy. When a real feature lands, its entry says what it needs and the layout load asks `may()` for it.
//
// Coming soon (Alex, 2026-11-18: show them inactive, and keep a note so they are not forgotten). Each is drawn
// disabled: not a link, not focusable, its name read with "coming soon". What each needs when its feature lands:
// - Search: the palette opens (Alex, 2026-11-26: shadcn's Command on Bits UI) with pages and commands
//   (#lib/shell/commands.ts), and for a member the web through SearXNG (Alex, 2026-12-02); searching people and posts needs a
//   server route with its policy and honest results, then the palette lists them.
// - Saved, Your communities, Help (menu); New post, Share a link, Ask a question (Create): a real flow or page each,
//   with its route and policy; then its row becomes a link, with tests.
// - Messages: a real list with a count, loading and error states; until then it says it is coming.
// - Notifications: the inbox at /notifications. The bell's count and rows come from the layout load.
// - Community and Explore (tabs): a page each with its route and policy; then the entry gets its `route`.
import type { IconName } from "#lib/components/icon/index.js";
import type { StaticRoute } from "#lib/static-route.ts";

/** One place the shell offers: a link to its route when it runs today, drawn disabled as coming soon without one. */
export type Destination = Readonly<{ label: string; icon: IconName; route?: StaticRoute }>;

/** A header button that opens a panel saying what is coming there. */
export type Panel = Readonly<{ id: string; label: string; icon: IconName; empty: string; all: string }>;

export type Shell = Readonly<{
  signedIn: boolean;
  /** The tab row at the top of the content area. */
  tabs: readonly Destination[];
  /** The menu button's panel. */
  menu: readonly Destination[];
  /** The Create panel; empty for a visitor, who gets no Create button. */
  create: readonly Destination[];
  /** Messages and Notifications; empty for a visitor. */
  panels: readonly Panel[];
}>;

export const SHELL_TEXT = {
  skip: "Skip to content",
  brandName: "unset",
  brandSuffix: ".sh",
  homeLabel: "unset.sh home",
  menu: "Menu",
  more: "More on unset.sh",
  search: "Search unset.sh",
  searchSoon: "Search is coming soon. You will search unset.sh here.",
  noMatch: "No page or command matches. Searching people and posts is coming soon.",
  web: "Web",
  searchWeb: (words: string) => `Search the web for “${words}”`,
  webSearching: "Searching the web…",
  prefixHelp: "Start with > for actions or / for pages.",
  back: "Back",
  create: "Create",
  moreActions: "More actions",
  account: "Your account",
  accountMenu: "Account menu",
  yourProfile: "Your profile",
  settings: "Settings",
  signIn: "Sign in",
  signOut: "Sign out",
  mainNav: "Main",
  close: "Close",
  comingSoon: "coming soon",
  soon: "Soon",
} as const;

const TABS: readonly Destination[] = [
  { label: "Home", icon: "home", route: "/(app)/home" },
  { label: "Community", icon: "community" },
  { label: "Explore", icon: "explore" },
];

const VISITOR_MENU: readonly Destination[] = [{ label: "Help", icon: "help" }];
const MEMBER_MENU: readonly Destination[] = [
  { label: "Saved", icon: "saved" },
  { label: "Your communities", icon: "community" },
  { label: "Help", icon: "help" },
];

const CREATE: readonly Destination[] = [
  { label: "New post", icon: "edit" },
  { label: "Share a link", icon: "link" },
  { label: "Ask a question", icon: "help" },
];

const PANELS: readonly Panel[] = [
  {
    id: "messages-menu",
    label: "Messages",
    icon: "comment",
    empty: "Messages are coming soon. Your conversations will appear here.",
    all: "Open inbox",
  },
  {
    id: "notifications-menu",
    label: "Notifications",
    icon: "notifications",
    empty: "Notifications are coming soon. You will see them here.",
    all: "View all notifications",
  },
];

/** What the shell offers this caller: a member when the gate found a session, otherwise a visitor. */
export function shellFor(signedIn: boolean): Shell {
  return signedIn
    ? { signedIn, tabs: TABS, menu: MEMBER_MENU, create: CREATE, panels: PANELS }
    : { signedIn, tabs: TABS, menu: VISITOR_MENU, create: [], panels: [] };
}
