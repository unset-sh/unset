<!--
  The last row of an item's form (item-popover.svelte): Cancel, Done and, for an item already on the card, a named button
  that takes it off, so removing one needs no right-click. It stays in view while a long form scrolls.
-->
<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import IconButton from "../icon-button.svelte";

  let {
    item,
    onremove,
  }: {
    /** What the form edits, as its Remove button names it ("picture"). */
    item?: string;
    /** Takes the item off the card, whatever the fields hold; absent for a new one. */
    onremove?: (() => void) | undefined;
  } = $props();
</script>

<div class="sticky bottom-0 -mb-4 flex justify-end gap-2 bg-popover pb-4">
  {#if onremove !== undefined}
    <Button type="button" variant="outline" class="me-auto" onclick={onremove}>
      <Icon name="delete" size={16} />Remove {item}
    </Button>
  {/if}
  <Popover.Close>
    {#snippet child({ props })}<IconButton {...props} variant="outline" icon="close" label="Cancel" />{/snippet}
  </Popover.Close>
  <IconButton type="submit" icon="done" label="Done" />
</div>
