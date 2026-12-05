// The settings pages, in the order the settings frame lists them (routes/(app)/settings/+layout.svelte). The command
// palette's Go to list reads the same list (#lib/shell/commands.ts), so a new settings page appears in both.
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import type { RouteId } from "$app/types";

export type SettingsPage = Readonly<{ label: string; route: RouteId & `/(app)/settings/${string}`; icon: IconName }>;

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  { label: "Profile", route: "/(app)/settings/profile", icon: "profile" },
  { label: "Privacy", route: "/(app)/settings/privacy", icon: "private" },
  { label: "Blocked and muted", route: "/(app)/settings/blocked", icon: "tabler:user-x" },
  { label: "Search", route: "/(app)/settings/search", icon: "search" },
  { label: "Appearance", route: "/(app)/settings/appearance", icon: "bulb-on" },
  { label: "Security", route: "/(app)/settings/security", icon: "tabler:shield" },
  { label: "Account", route: "/(app)/settings/account", icon: "settings" },
];
