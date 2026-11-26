<!-- Settings: every settings page in the settings frame, with its side list. -->
<script lang="ts">
  import SettingsFrame from "#lib/components/settings/settings-frame.svelte";
  import { SETTINGS_PAGES } from "#lib/shell/settings.ts";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();
</script>

<SettingsFrame label="Settings" pages={SETTINGS_PAGES}>{@render children()}</SettingsFrame>
