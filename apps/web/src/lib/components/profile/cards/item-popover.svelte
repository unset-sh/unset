<!--
  The small form an item of a card opens in the editor (a link, a contact button, the add row), anchored to the item
  that opens it. Bits UI 2.20.6's Popover does the work (node_modules/bits-ui/dist/bits/popover/popover.svelte.js and
  utilities/floating-layer/types.d.ts, use-floating-layer.svelte.js): the trigger, which is the item itself, opens it on
  a click, Enter or Space and carries aria-haspopup and aria-expanded; the content traps focus, closes on Escape or a
  press outside and gives focus back to the item. Bits gives the content no role, so it is named here as a dialog with
  the form's name (ITEM_FORM_ROLE), which also keeps the card selected while focus is in it (the route's selection.ts).
  `hideWhenDetached` hides it once its item scrolls out of view, under the header or out of its card's list
  (floating-layer/types.d.ts `hideWhenDetached`, use-floating-layer.svelte.js `hide`, referenceHidden). It opens below the item (`side`), and Floating UI's
  shift then flip, on by default (`avoidCollisions`), slide it along the item and put it above when there is no room
  below; flip's fallback is the opposite side only, so it never opens beside the item. `collisionPadding` keeps it clear
  of the sticky header and the floating save bar, whose room the page measures. Brand's content keeps its own portal,
  fixed positioning and z-50, and Floating UI's autoUpdate moves it with the item as the page scrolls.
  Bits' shift moves the form only along the item (`crossAxis: false`, use-floating-layer.svelte.js), so a form taller
  than the room on either side ran off the window and its item with it. The form is capped at the room Floating UI's
  size middleware measures on the side it opens (`--bits-popover-content-available-height`, bits-ui 2.20.6
  internal/floating-svelte/floating-utils.svelte.js) and scrolls inside itself, as the gallery's dropdown menu does;
  and the item is brought into view as its form opens, so there is room for it and it is not hidden at once.
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import * as Popover from "@unset-sh/ui/components/ui/popover/index.js";
  import { ITEM_FORM_ROLE } from "./item-editor.ts";

  let {
    id,
    open,
    onopen,
    label,
    padding,
    closeFocus,
    trigger,
    children,
  }: {
    /** The trigger's id, which the page hands focus to. */
    id: string;
    open: boolean;
    onopen: (open: boolean) => void;
    /** The form's accessible name ("Edit link"). */
    label: string;
    padding: { top: number; bottom: number };
    /** The id that takes focus when the form closes, instead of its trigger (the item an add made); null keeps it. */
    closeFocus?: () => string | null;
    trigger: Snippet<[Record<string, unknown>]>;
    children: Snippet;
  } = $props();

  /** A gap of the page's 0.5rem on every side, past the header and the save bar. */
  const GAP = 8;

  // Scrolls the window and the item's own list only as far as the item needs; html's scroll-padding keeps it below
  // the sticky header.
  $effect(() => {
    if (open) document.getElementById(id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  function afterClose(event: Event) {
    const next = closeFocus?.() ?? null;
    if (next === null) return;
    event.preventDefault();
    void tick().then(() => document.getElementById(next)?.focus());
  }
</script>

<Popover.Root bind:open={() => open, onopen}>
  <Popover.Trigger {id}>
    {#snippet child({ props })}{@render trigger(props)}{/snippet}
  </Popover.Trigger>
  <Popover.Content
    side="bottom"
    align="start"
    collisionPadding={{ top: padding.top + GAP, bottom: padding.bottom + GAP, left: GAP, right: GAP }}
    role={ITEM_FORM_ROLE}
    aria-label={label}
    hideWhenDetached
    class="max-h-(--bits-popover-content-available-height) overflow-y-auto"
    onCloseAutoFocus={afterClose}
  >
    {@render children()}
  </Popover.Content>
</Popover.Root>
