<script lang="ts">
  import SettingsFrame from "#lib/components/settings/settings-frame.svelte";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();
</script>

<SettingsFrame>{@render children()}</SettingsFrame>
