<!--
  The card's "More" button: a dropdown of the same rows (card-actions.ts) the site's right-click menu shows for the card
  (the page hands the shell those with `contextActions` on the card's cell), so keyboard and touch reach every one.
  `groups` are those rows (`cardGroups`): for a text card, its words as Markdown first.
  Bits UI owns the dropdown's keyboard, focus and ARIA (bits-ui 2.20.6 DropdownMenu). Closing it gives focus back to
  the card's cell, or to the control a row named.
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import ActionRows from "#lib/components/shell/action-rows.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as DropdownMenu from "@unset-sh/ui/components/ui/dropdown-menu/index.js";
  import type { ContextAction, ContextGroup } from "#lib/shell/context-menu.ts";

  let {
    label,
    groups,
    cell,
    afterClose,
    children,
  }: {
    /** The card's name, as the More button announces it ("Card 2 actions"). */
    label: string;
    groups: ContextGroup[];
    /** The id of the card's cell, where focus goes back when the menu closes. */
    cell: string;
    /** The id of the control a row handed focus to, or null for none (CardActions `closeFocus`). */
    afterClose: () => string | null;
    children: Snippet;
  } = $props();

  const run = (action: ContextAction) => void action.onSelect();

  function closeFocus(event: Event) {
    const next = afterClose() ?? cell;
    event.preventDefault();
    void tick().then(() => document.getElementById(next)?.focus());
  }
</script>

<!--
  The More button is brand's board actions button (data-board-actions) over the card's top end corner. Brand shows it
  while the card is hovered or holds focus, and on every card on a touch screen; a right-click opens the same rows.
-->
<div data-board-content class="relative">
  {@render children()}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button {...props} data-board-actions type="button" variant="ghost" size="icon-sm" aria-label="{label} actions">
          <Icon name="more" size={16} />
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content class="w-56" align="end" collisionPadding={8} onCloseAutoFocus={closeFocus}>
      <ActionRows Menu={DropdownMenu} {groups} {run} />
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</div>
