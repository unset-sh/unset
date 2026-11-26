<!-- Settings: every settings page in the settings frame, with its side list. -->
<script lang="ts">
  import SettingsFrame from "#lib/components/settings/settings-frame.svelte";
  import type { IconName } from "#lib/components/icon/index.js";
  import type { RouteId } from "$app/types";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();

  const PAGES: readonly { label: string; route: RouteId & `/(app)/settings/${string}`; icon: IconName }[] = [
    { label: "Profile", route: "/(app)/settings/profile", icon: "profile" },
    { label: "Privacy", route: "/(app)/settings/privacy", icon: "private" },
    { label: "Appearance", route: "/(app)/settings/appearance", icon: "bulb-on" },
    { label: "Account", route: "/(app)/settings/account", icon: "settings" },
  ];
</script>

<SettingsFrame label="Settings" pages={PAGES}>{@render children()}</SettingsFrame>
