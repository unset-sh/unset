// The palette's pages and form actions. Bits UI owns search, ranking and selection; every entry runs directly.
// Hiding an action is presentation only: the destination route still checks its own policy.
import { computeCommandScore } from "bits-ui";
import type { IconName } from "#lib/components/icon/index.js";
import { THEMES, type Theme } from "#lib/theme.ts";
import { SETTINGS_PAGES } from "./settings.ts";
import type { StaticRoute } from "#lib/static-route.ts";

export const GROUPS = [
  { id: "goto", heading: "Go to" },
  { id: "do", heading: "Do" },
] as const;

type Base = Readonly<{ id: string; label: string; icon: IconName; keywords?: string[] }>;
export type GoTo = Base & Readonly<{ group: "goto"; route: StaticRoute }>;
export type Action = Base &
  Readonly<{ group: "do"; action: "/logout" } | { group: "do"; action: "/settings/appearance"; theme: Theme }>;
export type Command = GoTo | Action;

/** What the palette offers this caller. No member form or settings link is offered to a visitor. */
export function commandsFor(signedIn: boolean): readonly Command[] {
  const home: GoTo = { id: "home", group: "goto", label: "Home", icon: "home", route: "/(app)/home" };
  if (!signedIn) return [home, { id: "sign-in", group: "goto", label: "Sign in", icon: "profile", route: "/login" }];
  return [
    home,
    {
      id: "notifications",
      group: "goto",
      label: "Notifications",
      icon: "notifications",
      keywords: ["inbox", "alerts"],
      route: "/(app)/notifications",
    },
    ...SETTINGS_PAGES.map((page): GoTo => ({
      id: `settings-${page.label.toLowerCase()}`,
      group: "goto",
      label: `${page.label} settings`,
      icon: page.icon,
      keywords: ["preferences"],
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
    { id: "sign-out", group: "do", label: "Sign out", icon: "signout", keywords: ["log out"], action: "/logout" },
  ];
}

/**
 * The palette's prefixes: the first character of a search narrows it to one group (">" the things to do, "/" the pages)
 * or asks for this list ("?"). Only prefixes that work today are offered; people, communities, tags and web search come
 * with the features behind them.
 */
export const PREFIXES = [
  { key: ">", group: "do", help: "actions" },
  { key: "/", group: "goto", help: "pages" },
] as const;
export const HELP_KEY = "?";

/** A search split into its prefix (if any) and the words after it. */
export function parseSearch(search: string): { group: Command["group"] | "help" | undefined; words: string } {
  const first = search.trimStart().charAt(0);
  const rest = search.trimStart().slice(1).trim();
  if (first === HELP_KEY) return { group: "help", words: rest };
  const prefix = PREFIXES.find((candidate) => candidate.key === first);
  return prefix === undefined ? { group: undefined, words: search } : { group: prefix.group, words: rest };
}

/**
 * The filter Bits UI's Command takes (bits-ui 2.20.6, CommandRootProps.filter): its own scoring of the words after any
 * prefix, and no match outside the prefix's group. The help prefix matches nothing, so the palette shows its help text.
 */
export function filterFor(commands: readonly Command[]) {
  const groupOf = new Map(commands.map((command) => [command.label, command.group]));
  return (value: string, search: string, keywords?: string[]): number => {
    const { group, words } = parseSearch(search);
    if (group === "help") return 0;
    if (group !== undefined && groupOf.get(value) !== group) return 0;
    return words === "" ? 1 : computeCommandScore(value, words, keywords);
  };
}
