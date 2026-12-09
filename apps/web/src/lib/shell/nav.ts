// What the app shell (routes/(app)/+layout.svelte) offers, decided on the server by its layout load: the component only
// draws the lists it is given.
//
// A visitor gets the menu, the wordmark, search and Sign in; a member also gets Create, Messages, Notifications and
// their account menu. Hiding an entry is only presentation: every route still checks its own
// policy. When a real feature lands, its entry says what it needs and the layout load asks `may()` for it.
//
// Coming soon (show them inactive, and keep a note so they are not forgotten). Each is drawn
// disabled: not a link, not focusable, its name read with "coming soon". What each needs when its feature lands:
// - Search: the palette opens (shadcn's Command on Bits UI) with pages and commands
//   (#lib/shell/commands.ts), and for a member people (Explore) and the web through SearXNG; searching posts needs a
//   server route with its policy and honest results, then the palette lists them.
// - New post, which waits for unset's other AT Protocol modules, and Ask a question, which waits for an AI agent that
//   reads the docs (Create): a real flow or page each, with its route and policy; then its row becomes a link, with
//   tests.
// - Messages: with chat configured (CHAT_ORIGIN), the chat box (components/shell/chat-dock.svelte) from unset.cc,
//   with its count, or a "!" until messages setup is ready; without script, a link to the chat page. Without chat,
//   it says messages are not turned on.
// - Notifications: the inbox at /notifications. The bell's count and rows come from the layout load.
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import type { StaticRoute } from "#lib/static-route.ts";

/** One place the shell offers: a link to its route when it runs today, drawn disabled as coming soon without one. */
export type Destination = Readonly<{ label: string; icon: IconName; route?: StaticRoute }>;

/** Where a member's messages setup stands, as the API's GET /me/chat/setup answers. */
export const CHAT_SETUP = ["not_started", "key_saved", "ready", "needs_attention"] as const;
export type ChatSetup = (typeof CHAT_SETUP)[number];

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
  /** Messages and Notifications; empty for a visitor. Messages is left out when `chat` replaces it. */
  panels: readonly Panel[];
  /** The chat page's origin for a member when chat is on, else null. */
  chat: string | null;
}>;

export const SHELL_TEXT = {
  skip: "Skip to content",
  brandName: "unset",
  brandSuffix: ".sh",
  homeLabel: "unset.sh home",
  menu: "Menu",
  more: "More on unset.sh",
  search: "Search unset.sh",
  results: "Search results",
  findPeopleField: "Find people by name or handle",
  find: "Find",
  searchHelp: "Type to go to a page, run an action or find people. Searching posts is coming soon.",
  noMatch: "No page or command matches. Searching posts is coming soon.",
  people: "People",
  findPeople: (words: string) => `Find people named “${words}”`,
  web: "Web",
  searchWeb: (words: string) => `Search the web for “${words}”`,
  peopleSearching: "Finding people…",
  peopleNeedsAccount: "Open Explore to find people.",
  prefixHelp: "Start with > to list only actions.",
  back: "Back",
  create: "Create",
  moreActions: "More actions",
  moreActionsWaiting: (count: string) => `More actions, ${count} waiting`,
  moreActionsSetup: "More actions, messages setup not finished",
  account: "Your account",
  accountMenu: "Account menu",
  yourProfile: "Your profile",
  yourPictures: "Your pictures",
  settings: "Settings",
  signIn: "Sign in",
  signOut: "Sign out",
  mainNav: "Main",
  close: "Close",
  comingSoon: "coming soon",
  soon: "Soon",
  messages: "Messages",
  messagesWaiting: (count: string) => `Messages, ${count} with new messages`,
  messagesSetup: "Messages, setup not finished",
  messagesBox: "Messages",
  messagesOpening: "Opening your messages…",
  messagesSlow: "Messages are taking longer than usual to open.",
  messagesRetry: "Try again",
  closeMessages: "Close Messages",
} as const;

const TABS: readonly Destination[] = [
  { label: "Dashboard", icon: "tabler:layout-dashboard", route: "/(app)/home" },
  { label: "Community", icon: "community", route: "/(app)/communities" },
  { label: "Explore", icon: "explore", route: "/(app)/explore" },
];

const HELP: Destination = { label: "Help", icon: "help", route: "/(app)/help" };
const VISITOR_MENU: readonly Destination[] = [HELP];
const MEMBER_MENU: readonly Destination[] = [
  { label: "Bookmarks", icon: "saved", route: "/(app)/me/bookmarks" },
  { label: "Your communities", icon: "community", route: "/(app)/communities" },
  HELP,
];

const CREATE: readonly Destination[] = [
  { label: "New post", icon: "edit" },
  { label: "Ask a question", icon: "help" },
  { label: "Start a community", icon: "community", route: "/(app)/communities/new" },
];

const PANELS: readonly Panel[] = [
  {
    id: "messages-menu",
    label: "Messages",
    icon: "comment",
    empty: "Messages are not turned on here yet.",
    all: "Open inbox",
  },
  {
    id: "notifications-menu",
    label: "Notifications",
    icon: "notifications",
    empty: "No notifications yet. Friend requests and account alerts show up here.",
    all: "View all notifications",
  },
];

/**
 * What the shell offers this caller: a member when the gate found a session, otherwise a visitor. With `chatOrigin`
 * (web's CHAT_ORIGIN), a member's Messages is the chat on unset.cc rather than a panel saying it is coming.
 */
export function shellFor(signedIn: boolean, chatOrigin?: string): Shell {
  if (!signedIn) return { signedIn, tabs: TABS, menu: VISITOR_MENU, create: [], panels: [], chat: null };
  const chat = chatOrigin ?? null;
  const panels = chat === null ? PANELS : PANELS.filter((panel) => panel.id !== "messages-menu");
  return { signedIn, tabs: TABS, menu: MEMBER_MENU, create: CREATE, panels, chat };
}
