<!--
  Figma's Feedback/Inline: a filled block with a status line and an explanation. Built on ui's Alert, as a note, not
  an alert: most of these stay on the screen, and only `live` ones are announced.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";

  let {
    title,
    text,
    live = false,
    children,
  }: { title: string; text?: string; live?: boolean; children?: Snippet } = $props();
</script>

<Alert.Root class="border-0 bg-muted" role={live ? "alert" : "note"}>
  <Alert.Title>{title}</Alert.Title>
  {#if text !== undefined}
    <Alert.Description>{text}</Alert.Description>
  {/if}
  {@render children?.()}
</Alert.Root>
