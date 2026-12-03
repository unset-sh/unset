<!--
  The box's conversation window (Figma desktop_maya, desktop_unlock, mobile_maya): a 64px header (`title`, with an
  optional back arrow, `actions`, Minimise and Close), then `children`, which scroll inside it. Alone, it fills the
  frame the shell sized to it (360×560 at the bottom right, the whole screen on a phone); while the menu is open in
  the same frame (`floating`), it keeps that size and place itself. `phone` draws the phone header: 72px, a back arrow
  and no Minimise ("windows do not overlap on a phone").
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  let {
    ref = $bindable(),
    title,
    actions,
    children,
    floating = false,
    hidden = false,
    phone = false,
    onBack,
    onMinimise,
    onClose,
    closeLabel = "Close conversation",
  }: {
    ref?: HTMLElement | undefined;
    title: Snippet;
    actions?: Snippet;
    children: Snippet;
    floating?: boolean;
    hidden?: boolean;
    phone?: boolean;
    onBack?: (() => void) | undefined;
    onMinimise?: (() => void) | undefined;
    onClose?: (() => void) | undefined;
    closeLabel?: string;
  } = $props();

  const control = "pointer-coarse:size-12";
</script>

<section
  bind:this={ref}
  tabindex="-1"
  aria-labelledby="dock-window-heading"
  data-dock-chrome
  {hidden}
  class={[
    "flex flex-col overflow-hidden border bg-card text-card-foreground shadow-md outline-none",
    !phone && "rounded-xl",
    floating ? "absolute right-5.5 bottom-4 h-[min(35rem,calc(100%-1.5rem))] w-90" : "size-full",
  ]}
>
  <header class={["flex shrink-0 items-center gap-3 border-b bg-muted/40 pr-2 pl-3", phone ? "h-18" : "h-16"]}>
    {#if onBack !== undefined}
      <Button
        variant="ghost"
        size="icon-sm"
        class={phone ? "size-11 pointer-coarse:size-12" : control}
        onclick={onBack}
      >
        <Icon name="back" size={20} label="Back to chats" />
      </Button>
    {/if}
    <h2 id="dock-window-heading" class={["flex min-w-0 flex-1 items-center gap-3", phone ? "text-base" : "text-sm"]}>
      {@render title()}
    </h2>
    {@render actions?.()}
    {#if onMinimise !== undefined && !phone}
      <Button variant="ghost" size="icon-sm" class={control} onclick={onMinimise}>
        <Icon name="remove" size={20} label="Minimise conversation" />
      </Button>
    {/if}
    {#if onClose !== undefined}
      <Button
        variant="ghost"
        size="icon-sm"
        class={phone ? "size-11 pointer-coarse:size-12" : control}
        onclick={onClose}
      >
        <Icon name="close" size={20} label={closeLabel} />
      </Button>
    {/if}
  </header>
  {@render children()}
</section>
