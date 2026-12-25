<!--
  An action the open page offers, in the search palette (search-palette.svelte). It leaves the list with its page: Bits UI
  moves its row while ranking, out of the range Svelte would remove it by. The row is the element Bits UI puts around the
  item, taken from there because one more around it makes Bits UI scroll the group's heading into view at every step.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import CommandItem from "@unset-sh/ui/components/ui/command/command-item.svelte";
  import type { PageAction } from "#lib/shell/commands.ts";
  import { onDestroy } from "svelte";

  let { command, onSelect }: { command: PageAction; onSelect: () => void } = $props();

  let item = $state<HTMLElement | null>(null);
  /** Kept while the words hide the item, whose row stays. */
  let row: Element | null = null;
  $effect(() => {
    if (item !== null) row = item.parentElement;
  });
  onDestroy(() => row?.remove());
</script>

<CommandItem bind:ref={item} value={command.label} keywords={command.keywords ?? []} {onSelect}>
  <Icon name={command.icon} />{command.label}
</CommandItem>
