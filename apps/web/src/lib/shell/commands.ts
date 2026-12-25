// The palette's pages and form actions, and the actions the open page offers. Bits UI owns search, ranking and
// selection; every entry runs directly.
// Hiding an action is presentation only: the destination route still checks its own policy.
import { computeCommandScore } from "bits-ui";
import { createContext } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import { THEMES, type Theme } from "#lib/theme.ts";
import { SETTINGS_PAGES } from "./settings.ts";
import type { StaticRoute } from "#lib/static-route.ts";

export const GROUPS = [
  { id: "goto", heading: "Pages" },
  { id: "do", heading: "Actions" },
] as const;

type Base = Readonly<{ id: string; label: string; icon: IconName; keywords?: string[] }>;
export type GoTo = Base & Readonly<{ group: "goto"; route: StaticRoute }>;
export type Action = Base &
  Readonly<{ group: "do"; action: "/logout" } | { group: "do"; action: "/settings/appearance"; theme: Theme }>;
/** An action the open page offers (the profile editor's "Add a card"), or a page only the shell can name (your own page, Messages): it runs on that page, never posts. */
export type PageAction = Base & Readonly<{ group: "goto" | "do"; run: () => void }>;
export type Command = GoTo | Action | PageAction;

/** The actions the open pages offer the palette. A page offers them from an effect, which the server never runs. */
export type PageActions = Readonly<{
  /** Offers `action` in the palette until the returned function takes it back; call it from the page's `$effect`. */
  offer: (action: PageAction) => () => void;
  /** What the open pages offer, after the palette's own commands. */
  list: () => readonly PageAction[];
}>;

export function createPageActions(): PageActions {
  const offered = new SvelteSet<PageAction>();
  return {
    offer: (action) => {
      offered.add(action);
      return () => void offered.delete(action);
    },
    list: () => [...offered],
  };
}

const [readPageActions, writePageActions, hasPageActions] = createContext<PageActions>();

/** Gives the layout's tree its own page actions, so no two visitors share them. */
export const setPageActions = (): PageActions => writePageActions(createPageActions());

/** The page actions of this component's tree; a tree without a layout that set them has no palette to offer to. */
export const getPageActions = (): PageActions => (hasPageActions() ? readPageActions() : createPageActions());

/** What the palette offers this caller. No member form or settings link is offered to a visitor. */
export function commandsFor(signedIn: boolean): readonly Command[] {
  const home: GoTo = {
    id: "home",
    group: "goto",
    label: "Dashboard",
    icon: "tabler:layout-dashboard",
    route: "/(app)/home",
  };
  const explore: GoTo = {
    id: "explore",
    group: "goto",
    label: "Explore",
    icon: "explore",
    keywords: ["people", "discover", "find"],
    route: "/(app)/explore",
  };
  if (!signedIn)
    return [home, explore, { id: "sign-in", group: "goto", label: "Sign in", icon: "profile", route: "/login" }];
  return [
    home,
    explore,
    {
      id: "notifications",
      group: "goto",
      label: "Notifications",
      icon: "notifications",
      keywords: ["inbox", "alerts"],
      route: "/(app)/notifications",
    },
    {
      id: "pictures",
      group: "goto",
      label: "Your pictures",
      icon: "carousel",
      keywords: ["images", "photos", "uploads", "library"],
      route: "/(app)/me/pictures",
    },
    {
      id: "bookmarks",
      group: "goto",
      label: "Bookmarks",
      icon: "saved",
      keywords: ["saved", "favourites", "favorites", "later"],
      route: "/(app)/me/bookmarks",
    },
    ...SETTINGS_PAGES.map((page): GoTo => ({
      id: `settings-${page.label.toLowerCase()}`,
      group: "goto",
      label: `${page.label} settings`,
      icon: page.icon,
      keywords: ["preferences", ...page.keywords],
      route: page.route,
    })),
    ...THEMES.map((theme): Action => ({
      id: `theme-${theme.value}`,
      group: "do",
      label: `${theme.label} theme`,
      icon: "bulb-on",
      keywords: ["appearance", `${theme.label} mode`],
      action: "/settings/appearance",
      theme: theme.value,
    })),
    {
      id: "sign-out",
      group: "do",
      label: "Sign out of every tab",
      icon: "signout",
      keywords: ["log out"],
      action: "/logout",
    },
  ];
}

/** The palette's prefixes: ">" narrows a search to the actions, and "?" asks for this list. A search with no prefix also offers the web (search-palette.svelte). */
export const PREFIXES = [{ key: ">", group: "do", help: "actions" }] as const;
export const HELP_KEY = "?";

/** A search split into its prefix (if any) and the words after it. */
export function parseSearch(search: string): { group: Command["group"] | "help" | undefined; words: string } {
  const first = search.trimStart().charAt(0);
  const rest = search.trimStart().slice(1).trim();
  if (first === HELP_KEY) return { group: "help", words: rest };
  const prefix = PREFIXES.find((candidate) => candidate.key === first);
  return prefix === undefined ? { group: undefined, words: search } : { group: prefix.group, words: rest };
}

/** The value prefix of the palette's web-search items, which match any search with no prefix (search-palette.svelte). */
export const WEB_VALUE = "web:";
const PERSON_VALUE = `${WEB_VALUE}person:`;
/** The value of a person the live search found for some words, and a match for those words alone; its name and handle are the keywords, so it ranks as a match. */
export function personValue(words: string, did: string): string {
  return `${PERSON_VALUE}${JSON.stringify(words)}${did}`;
}
/** Live people suggestions wait for this many characters and for typing to pause. They come from unset's own index; the web is searched only when the member picks "Search the web for …". */
export const PEOPLE_MIN_CHARS = 3;
export const PEOPLE_PAUSE_MS = 400;

/** The words to search the web for, or "" when the search has a prefix or is empty. */
export function webWords(search: string): string {
  const { group, words } = parseSearch(search);
  return group === undefined ? words.trim() : "";
}

/** The filter Bits UI's Command takes: its own scoring of the words after any prefix, and no match outside the prefix's group. The help prefix matches nothing. */
export function filterFor(commands: readonly Command[]) {
  const groupOf = new Map(commands.map((command) => [command.label, command.group]));
  return (value: string, search: string, keywords?: string[]): number => {
    const { group, words } = parseSearch(search);
    // The lowest score that still shows: a page or action whose name matches comes first, so Enter opens it.
    if (value.startsWith(PERSON_VALUE)) {
      const found = webWords(search);
      if (found === "" || !value.startsWith(personValue(found, ""))) return 0;
      const names = keywords ?? [];
      // A name typed in full is the best match there is, above any page whose words merely contain it.
      if (names.some((name) => name.toLowerCase() === found.toLowerCase())) return 2;
      return Math.max(Number.MIN_VALUE, ...names.map((name) => computeCommandScore(name, found)));
    }
    if (value.startsWith(WEB_VALUE)) return webWords(search) === "" ? 0 : Number.MIN_VALUE;
    if (group === "help") return 0;
    if (group !== undefined && groupOf.get(value) !== group) return 0;
    return words === "" ? 1 : computeCommandScore(value, words, keywords);
  };
}
