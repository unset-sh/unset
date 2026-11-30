// The palette's pages and form actions. Bits UI owns search, ranking and selection; every entry runs directly.
// Hiding an action is presentation only: the destination route still checks its own policy.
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
