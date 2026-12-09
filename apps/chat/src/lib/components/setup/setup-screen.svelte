<!--
  The layout every Figma setup and unlock frame shares (chat figma-gap §1): a header with the wordmark and, when the
  page came from unset.sh, a "Setup" link back; then the eyebrow, the title, the body and the screen's own content;
  then the actions, pinned to the bottom. In the box's menu and window (`compact`, Figma desktop_setup and
  desktop_unlock) the header and eyebrow go, the title is the popover's 16px, and the actions follow the content.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let {
    eyebrow,
    title,
    text,
    compact = false,
    setup = null,
    onsetup,
    children,
    actions,
  }: {
    eyebrow: string;
    title: string;
    text?: string;
    compact?: boolean;
    /** Where "Setup" goes on unset.sh; null hides it. */
    setup?: string | null;
    /** Stands in for following the link, as on an unsaved key (leave_key). */
    onsetup?: (event: MouseEvent) => void;
    children?: Snippet;
    actions?: Snippet;
  } = $props();
</script>

<div
  class={["mx-auto flex w-full max-w-md flex-1 flex-col", compact ? "gap-3 px-3 pt-1 pb-2" : "gap-6 px-6 pt-4 pb-6"]}
>
  {#if !compact}
    <header class="flex items-center justify-between">
      <span class="font-heading text-xl font-semibold tracking-[-0.04em]">unset</span>
      {#if setup !== null}
        <Button variant="ghost" size="lg" href={setup} onclick={onsetup}>Setup</Button>
      {/if}
    </header>
  {/if}
  <div class={["flex flex-col", compact ? "gap-3" : "gap-4"]} aria-live="polite">
    {#if !compact}
      <p class="text-xs font-medium tracking-wide text-muted-foreground uppercase">{eyebrow}</p>
    {/if}
    <!-- In the box (compact) the window's own h2 heads the screen, so the title ranks below it. -->
    <svelte:element this={compact ? "h3" : "h1"} class={compact ? "text-base font-medium" : "text-3xl font-bold"}
      >{title}</svelte:element
    >
    {#if text !== undefined}
      <p class={["text-muted-foreground", compact && "text-sm"]}>{text}</p>
    {/if}
    {@render children?.()}
  </div>
  {#if actions !== undefined}
    <div class={["flex flex-col gap-2", !compact && "mt-auto"]}>
      {@render actions()}
    </div>
  {/if}
</div>
