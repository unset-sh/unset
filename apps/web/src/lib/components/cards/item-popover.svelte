<!--
  The small form an item of a card opens in the editor, anchored to the item, using Bits UI's Popover: it opens from the
  item, traps focus, closes on Escape or an outside press and returns focus. The content is named a dialog (ITEM_FORM_ROLE),
  which keeps the card selected while focus is in it. It opens below the item, flips above when there is no room, is capped
  at the available height and scrolls inside itself. See apps/web/docs/site/profile-editor.md.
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
