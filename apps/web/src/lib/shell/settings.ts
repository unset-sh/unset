// Settings navigation and the command palette share the same destinations.
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import type { RouteId } from "$app/types";

export type SettingsPage = Readonly<{
  label: string;
  description: string;
  route: RouteId & `/(app)/settings/${string}`;
  icon: IconName;
  /** Other words people search for it by, in the command menu. */
  keywords: readonly string[];
}>;
export type SettingsGroup = Readonly<{ label: string; pages: readonly SettingsPage[] }>;

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    label: "You",
    pages: [
      {
        label: "Name and picture",
        description: "Your picture, name and introduction.",
        route: "/(app)/settings/profile",
        keywords: ["avatar", "picture", "bio", "display name"],
        icon: "profile",
      },
      {
        label: "Account",
        description: "Your handle, account ID, a copy of your data and account deletion.",
        route: "/(app)/settings/account",
        keywords: ["email", "handle", "delete account", "export", "download", "your data"],
        icon: "settings",
      },
    ],
  },
  {
    label: "Your experience",
    pages: [
      {
        label: "Appearance",
        description: "Choose how unset looks in this browser.",
        route: "/(app)/settings/appearance",
        keywords: ["theme", "dark mode"],
        icon: "bulb-on",
      },
      {
        label: "Accessibility",
        description: "Motion, text size, contrast, reading aloud and counts.",
        route: "/(app)/settings/accessibility",
        keywords: ["reduced motion", "larger text", "contrast", "read aloud", "screen reader"],
        icon: "tabler:text-caption",
      },
      {
        label: "Notifications",
        description: "Choose whose notifications show, and which count on the bell.",
        route: "/(app)/settings/notifications",
        keywords: ["bell", "badge", "mute", "alerts"],
        icon: "notifications",
      },
      {
        label: "Search defaults",
        description: "Your starting preferences for new searches.",
        route: "/(app)/settings/search",
        keywords: ["web search", "safe search"],
        icon: "search",
      },
      {
        label: "Plugins",
        description: "Add plugins and choose what each may read.",
        route: "/(app)/settings/plugins",
        keywords: ["apps", "extensions", "permissions"],
        icon: "apps",
      },
    ],
  },
  {
    label: "Privacy & safety",
    pages: [
      {
        label: "Privacy & visibility",
        description: "Choose who sees your page, how it is discovered, and which pictures you see.",
        route: "/(app)/settings/privacy",
        keywords: ["visibility", "audience", "public", "friend requests", "sensitive", "nudity", "blur"],
        icon: "private",
      },
      {
        label: "Blocked & muted",
        description: "Manage the people you block or hide from your experience.",
        route: "/(app)/settings/blocked",
        keywords: ["block", "mute"],
        icon: "tabler:user-x",
      },
      {
        label: "Security & access",
        description: "Manage verification, Messages recovery and signed-in browsers.",
        route: "/(app)/settings/security",
        keywords: ["password", "passkey", "sessions", "recovery key"],
        icon: "tabler:shield",
      },
    ],
  },
];

export const SETTINGS_PAGES: readonly SettingsPage[] = SETTINGS_GROUPS.flatMap((group) => group.pages);

/** The browser title of a settings page: its label in the index, so the two never drift apart. */
export function settingsTitle(route: SettingsPage["route"]): string {
  const page = SETTINGS_PAGES.find((candidate) => candidate.route === route);
  if (page === undefined) throw new Error(`Not a settings page: ${route}`);
  return `${page.label} · unset`;
}
