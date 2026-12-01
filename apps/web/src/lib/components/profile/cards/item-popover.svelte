<!--
  The small form an item of a card opens in the editor (a link, a contact button, the add row), anchored to the item
  that opens it. Bits UI 2.20.6's Popover does the work (node_modules/bits-ui/dist/bits/popover/popover.svelte.js and
  utilities/floating-layer/types.d.ts, use-floating-layer.svelte.js): the trigger, which is the item itself, opens it on
  a click, Enter or Space and carries aria-haspopup and aria-expanded; the content is a dialog that traps focus, closes
  on Escape or a press outside and gives focus back to the item. It opens below the item (`side`), and Floating UI's
  shift then flip, on by default (`avoidCollisions`), slide it along the item and put it above when there is no room
  below; flip's fallback is the opposite side only, so it never opens beside the item. `collisionPadding` keeps it clear
  of the sticky header and the floating save bar, whose room the page measures. `strategy="absolute"` positions it in
  the document, so it scrolls with the card, and z-5 puts it under the header and the save bar (both z-10).
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import * as Popover from "#lib/components/ui/popover/index.js";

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
    strategy="absolute"
    collisionPadding={{ top: padding.top + GAP, bottom: padding.bottom + GAP, left: GAP, right: GAP }}
    class="z-5"
    aria-label={label}
    onCloseAutoFocus={afterClose}
  >
    {@render children()}
  </Popover.Content>
</Popover.Root>
