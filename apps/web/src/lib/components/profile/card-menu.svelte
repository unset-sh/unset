<!--
  A card's actions: one set of rows (card-actions.ts), shown by a dropdown on the card's "More" button, which keyboard
  and touch reach, and by the site's right-click menu (components/shell/context-menu.svelte) for a right-click anywhere
  on the card's frame. The card hands the shell its rows with `contextActions` (#lib/shell/context-menu.ts); Bits UI
  owns the dropdown's keyboard, focus and ARIA (bits-ui 2.20.6 DropdownMenu).
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import { Icon } from "#lib/components/icon/index.js";
  import ActionRows from "#lib/components/shell/action-rows.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { type ContextAction, contextActions } from "#lib/shell/context-menu.ts";
  import { type CardActions, cardContribution, cardGroups } from "./card-actions.ts";

  let {
    label,
    actions,
    children,
  }: {
    /** The card's name, as the More button announces it ("Card 2 actions"). */
    label: string;
    actions: CardActions;
    children: Snippet;
  } = $props();

  const run = (action: ContextAction) => void action.onSelect();

  function closeFocus(event: Event) {
    const next = actions.closeFocus();
    if (next === null) return;
    event.preventDefault();
    void tick().then(() => document.getElementById(next)?.focus());
  }
</script>

<!--
  The More button is brand's board actions button (data-board-actions) over the card's top end corner. Brand shows it
  on keyboard focus, and on the selected card on a touch screen; a mouse reaches the same rows with a right-click.
-->
<div data-board-content {@attach contextActions((target) => cardContribution(actions, target))} class="relative">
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
      <ActionRows Menu={DropdownMenu} groups={cardGroups(actions)} {run} />
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</div>
