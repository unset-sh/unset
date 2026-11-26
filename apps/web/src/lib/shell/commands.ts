// The command palette's commands (search-dialog.svelte), decided here so the component only draws them. Alex,
// 2026-11-26: "Go to" lists the pages a caller can open, "Do" the actions they can run, and an action may open a
// list of choices under it (Theme opens Dark, Light and System). Every action is a real form post to a route that
// checks its own policy, so the palette grants nothing the page would not.
//
// A first character from PREFIXES narrows the palette to one group: "/" goes to a page, ">" runs a command (Alex,
// 2026-11-26, swapping them after comparing other apps). The rest of the agreed set arrives with what it searches:
// "@" people, "~" communities, "#" tags, "?" help and shortcuts, "!" a web search.
import type { IconName } from "#lib/components/icon/index.js";
import { THEMES } from "#lib/theme.ts";
import { SETTINGS_PAGES } from "./settings.ts";
import type { RouteId } from "$app/types";

export type Group = "goto" | "do";

/** Typing one of these first shows only its group. The one place a prefix is tied to a group. */
export const PREFIXES = { "/": "goto", ">": "do" } as const satisfies Readonly<Record<string, Group>>;

export type Prefix = keyof typeof PREFIXES;

export const GROUPS: readonly Readonly<{ id: Group; heading: string; prefix: Prefix }>[] = [
  { id: "goto", heading: "Go to", prefix: prefixOf("goto") },
  { id: "do", heading: "Do", prefix: prefixOf("do") },
];

function prefixOf(group: Group): Prefix {
  const found = (Object.keys(PREFIXES) as Prefix[]).find((prefix) => PREFIXES[prefix] === group);
  if (found === undefined) throw new Error(`No prefix for ${group}`);
  return found;
}

export type Choice = Readonly<{ value: string; label: string }>;

type Base = Readonly<{ id: string; label: string; icon: IconName; keywords?: readonly string[] }>;
/** Opens a page. */
export type GoTo = Base & Readonly<{ group: "goto"; route: RouteId }>;
/** Posts a form to `action`; with `choose`, the member picks one of its choices first, sent as its `field`. */
export type Action = Base &
  Readonly<{ group: "do"; action: string; choose?: Readonly<{ field: string; choices: readonly Choice[] }> }>;
/** Opens a list of more commands in place, such as Settings and its pages. */
export type Menu = Base & Readonly<{ group: Group; items: readonly Command[] }>;
export type Command = GoTo | Action | Menu;

/** What the palette offers this caller. Hiding a command is only presentation: each route checks its own policy. */
export function commandsFor(signedIn: boolean): readonly Command[] {
  const home: GoTo = { id: "home", group: "goto", label: "Home", icon: "home", route: "/(app)" };
  if (!signedIn) return [home, { id: "sign-in", group: "goto", label: "Sign in", icon: "profile", route: "/login" }];
  return [
    home,
    {
      id: "settings",
      group: "goto",
      label: "Settings",
      icon: "settings",
      keywords: ["preferences"],
      items: SETTINGS_PAGES.map((page): GoTo => ({
        id: `settings-${page.label.toLowerCase()}`,
        group: "goto",
        label: page.label,
        icon: page.icon,
        route: page.route,
      })),
    },
    {
      id: "theme",
      group: "do",
      label: "Theme",
      icon: "bulb-on",
      keywords: ["appearance", "dark mode", "light mode", "system"],
      action: "/settings/appearance",
      choose: { field: "theme", choices: THEMES },
    },
    { id: "sign-out", group: "do", label: "Sign out", icon: "signout", keywords: ["log out"], action: "/logout" },
  ];
}

export type Query = Readonly<{ group?: Group; text: string }>;

/** Splits what was typed into the group its prefix names, if any, and the text to match. */
export function parseQuery(input: string): Query {
  const first = input.trimStart().charAt(0);
  if (first in PREFIXES) return { group: PREFIXES[first as Prefix], text: input.trimStart().slice(1).trim() };
  return { text: input.trim() };
}

/** A row the palette draws: a command, and the name it is shown by. */
export type Row = Readonly<{ command: Command; label: string }>;

/**
 * The rows for what was typed, outside any opened menu. With no text, the commands themselves. With text, a menu's
 * own commands match too, named by their path ("Settings › Privacy"), so a page is found without opening its menu.
 * Text with "/" walks menus like a path (Alex, 2026-11-26: "/settings/profile"): each part before the last picks the
 * menu its label starts with, and the last part matches inside it ("settings/" lists every settings page).
 */
export function rowsFor(commands: readonly Command[], text: string): readonly Row[] {
  const slash = text.indexOf("/");
  if (slash >= 0) {
    const part = text.slice(0, slash).trim().toLowerCase();
    return commands.flatMap((command) =>
      "items" in command && part !== "" && command.label.toLowerCase().startsWith(part)
        ? rowsFor(command.items, text.slice(slash + 1).trim()).map((row) => named(command, row))
        : [],
    );
  }
  if (text === "") return commands.map((command) => ({ command, label: command.label }));
  return commands.flatMap((command) => [
    ...(matches(command, text) ? [{ command, label: command.label }] : []),
    ...("items" in command ? rowsFor(command.items, text).map((row) => named(command, row)) : []),
  ]);
}

const named = (menu: Command, row: Row): Row => ({ ...row, label: `${menu.label} › ${row.label}` });

/** Whether a command or choice matches the text: case-blind, on its label or a keyword. */
export function matches(item: Readonly<{ label: string; keywords?: readonly string[] }>, text: string): boolean {
  const needle = text.toLowerCase();
  return [item.label, ...(item.keywords ?? [])].some((word) => word.toLowerCase().includes(needle));
}
