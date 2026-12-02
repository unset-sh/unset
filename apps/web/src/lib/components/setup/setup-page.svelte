<!--
  One setup page (routes/setup): a small label for where the member is, the title, a line on what to do, the page's
  own content, and its actions. On a phone the actions sit at the bottom of the screen, within thumb reach.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    eyebrow,
    title,
    description,
    children,
    actions,
  }: { eyebrow: string; title: string; description: string; children?: Snippet; actions: Snippet } = $props();
</script>

<svelte:head><title>{title} · Unset</title></svelte:head>

<p class="m-0 text-xs font-medium tracking-wide text-muted-foreground uppercase">{eyebrow}</p>
<h1 class="mt-3 font-heading text-3xl font-semibold tracking-tight">{title}</h1>
<p class="mt-3 text-muted-foreground">{description}</p>
<div class="mt-6 grid gap-4">{@render children?.()}</div>
<div class="mt-auto grid gap-2 pt-10 md:mt-0">{@render actions()}</div>
