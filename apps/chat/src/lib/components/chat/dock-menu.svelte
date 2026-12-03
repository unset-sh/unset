<!--
  The box's recent-chat menu (Figma desktop_recent, mobile_recent): a 320px popover at the top right of the frame,
  which the shell sizes to the whole viewport below its toolbar while the menu is open (core/dock.ts). Behind it a
  transparent scrim dismisses it, as Escape does. Focus goes to the first `[data-menu-item]` in `children`, else to
  Close. On a phone (the frame is the viewport's width) it is inset 8px on both sides.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let { onClose, children }: { onClose: () => void; children: Snippet } = $props();

  function escape(event: KeyboardEvent) {
    if (event.key === "Escape") onClose();
  }

  function focusFirst(node: HTMLElement) {
    (
      node.querySelector<HTMLElement>("[data-menu-item]") ?? node.querySelector<HTMLElement>("[data-menu-close]")
    )?.focus();
  }
</script>

<svelte:window onkeydown={escape} />

<!-- Pointer only: Escape and Close do the same for the keyboard. -->
<button
  type="button"
  tabindex="-1"
  aria-label="Dismiss Messages menu"
  class="absolute inset-0 z-10 cursor-default"
  data-dock-chrome
  onclick={onClose}
></button>
<section
  aria-labelledby="dock-menu-heading"
  class="absolute top-0 right-3 z-20 flex max-h-[calc(100%-1rem)] w-80 flex-col gap-1 overflow-y-auto rounded-md border bg-popover p-2 text-popover-foreground shadow-md max-sm:right-2 max-sm:left-2 max-sm:w-auto"
  data-dock-chrome
  {@attach focusFirst}
>
  <div class="flex items-center gap-2 pr-1 pl-3">
    <h2 id="dock-menu-heading" class="flex-1 text-base font-medium">Messages</h2>
    <Button variant="ghost" size="icon-sm" class="pointer-coarse:size-12" onclick={onClose} data-menu-close>
      <Icon name="close" size={20} label="Close Messages menu" />
    </Button>
  </div>
  {@render children()}
</section>
