// What the app shell (routes/(app)/+layout.svelte) offers, decided on the server by its layout load: the component only
// draws the lists it is given. A visitor gets the menu, wordmark, search and Sign in; a member also gets Create,
// Messages, Notifications and their account menu. Hiding an entry is presentation only: every route checks its own
// policy. Features not built yet are drawn disabled, as "coming soon".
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
  searchSoon: "Search is coming soon. You will search unset.sh here.",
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

/** What the shell offers this caller: a member when the gate found a session, otherwise a visitor. With `chatOrigin`, a member's Messages is the chat on unset.cc. */
export function shellFor(signedIn: boolean, chatOrigin?: string): Shell {
  if (!signedIn) return { signedIn, tabs: TABS, menu: VISITOR_MENU, create: [], panels: [], chat: null };
  const chat = chatOrigin ?? null;
  const panels = chat === null ? PANELS : PANELS.filter((panel) => panel.id !== "messages-menu");
  return { signedIn, tabs: TABS, menu: MEMBER_MENU, create: CREATE, panels, chat };
}
