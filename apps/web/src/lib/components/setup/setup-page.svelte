<!--
  One setup page (routes/setup): a small label for where the member is, the title, a line on what to do, the page's
  own content, and its actions. On a phone the actions sit at the bottom of the screen, within thumb reach.
-->
<script lang="ts">
  import { page } from "$app/state";
  import { position, type StepId } from "#lib/setup/steps.ts";
  import type { Snippet } from "svelte";

  let {
    eyebrow,
    step,
    title,
    description,
    children,
    actions,
  }: {
    eyebrow: string;
    /** The numbered step this page belongs to, shown as "2 of 4" after the eyebrow. */
    step?: StepId;
    title: string;
    description: string;
    children?: Snippet;
    actions: Snippet;
  } = $props();
  const where = $derived(step === undefined ? null : position(step, page.data.chat === true));
</script>

<svelte:head><title>{title} · unset</title></svelte:head>

<p class="m-0 text-xs font-medium tracking-wide text-muted-foreground uppercase">
  {eyebrow}{#if where !== null}<span> · {where.index} of {where.of}</span>{/if}
</p>
<!-- Autofocus: after a step changes, SvelteKit puts focus here, so the next Tab starts at the step's own content, not the top. -->
<!-- svelte-ignore a11y_autofocus -->
<h1 tabindex="-1" autofocus class="mt-3 font-heading text-3xl font-semibold tracking-tight outline-none">{title}</h1>
<p class="mt-3 text-muted-foreground">{description}</p>
<div class="mt-6 grid gap-4">{@render children?.()}</div>
<div class="mt-auto grid gap-2 pt-10 md:mt-0">{@render actions()}</div>
