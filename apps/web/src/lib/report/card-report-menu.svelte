<!--
  A card's report menu for someone viewing another member's page: a NativePopover of links to the report form, one for
  the card and one for each picture it shows, so it works with no script. A page has many of them and its policy refuses
  a style attribute that would name each, so a menu is placed at the button that opened it, its implicit anchor
  (https://html.spec.whatwg.org/multipage/popover.html, https://drafts.csswg.org/css-anchor-position-1/#implicit).
-->
<script lang="ts">
  import { page } from "$app/state";
  import { NativePopover } from "@unset-sh/ui/components/native-popover/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import { type ReportItem, reportHref } from "#lib/report/subjects.ts";

  let { items, name, class: className }: { items: readonly ReportItem[]; name: string; class?: string } = $props();
  const menuId = $props.id();
</script>

{#if items.length > 0}
  <div class={className}>
    <IconButton variant="ghost" icon="more" label="Report {name}" popovertarget={menuId} />
  </div>
  <NativePopover
    id={menuId}
    aria-label="Report {name}"
    class="w-56 max-w-[calc(100vw-2rem)] gap-0 p-1 [position-anchor:auto] [position-area:bottom_span-left]"
  >
    {#each items as item (item.uri)}
      <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- reportHref builds the /report address -->
      <Button
        href={reportHref(item.uri, page.url.pathname)}
        variant="ghost"
        class="text-destructive hover:text-destructive w-full justify-start gap-2 pointer-coarse:min-h-11"
        data-sveltekit-reload
      >
        <Icon name="warning" size={16} />{item.label}
      </Button>
    {/each}
  </NativePopover>
{/if}
