<script lang="ts">
  import type { Snippet } from "svelte";
  import { resolve } from "$app/paths";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";

  let {
    name,
    letter,
    handle,
    did,
    description,
    editHref,
    /** Whether the public preview is showing rather than the editor. */
    previewing = false,
    ownPage,
    aside = false,
    children,
  }: {
    name: string;
    letter: string;
    handle?: string;
    did: string;
    description?: string;
    editHref?: string;
    previewing?: boolean;
    /** The member's own page (`/me/@<actor>`), to offer its other view: the public preview, or editing. */
    ownPage?: string;
    /** The right half of the header, beside the name. */
    aside?: boolean;
    children?: Snippet;
  } = $props();

  const panelId = $props.id();
  const titleId = `${panelId}-title`;
  const term = "font-mono text-xs leading-[22px] tracking-wider text-muted-foreground uppercase";
  const row = "flex items-baseline justify-between gap-3 border-t py-2 first:border-t-0 first:pt-0";
</script>

<div class="group/profile">
  <header
    class={aside
      ? "grid grid-cols-1 items-center gap-4 md:grid-cols-2 md:gap-5"
      : "flex flex-wrap items-center gap-4 md:gap-5"}
  >
    <div class="flex min-w-0 items-center gap-4 md:gap-5">
      <!-- A native popover: the button toggles it, Esc and a click outside close it (HTML popover, "auto"). -->
      <button
        type="button"
        popovertarget={panelId}
        popovertargetaction="toggle"
        aria-label="About {name}"
        class="bg-muted text-muted-foreground relative flex size-16 shrink-0 cursor-pointer items-center justify-center rounded-xl text-2xl font-semibold [anchor-name:--profile-avatar] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:size-20 md:text-3xl"
      >
        <span aria-hidden="true">{letter}</span>
        <span
          aria-hidden="true"
          class="bg-card text-foreground absolute -end-0.5 -bottom-0.5 flex size-6 items-center justify-center rounded-full border-2 border-background"
        >
          <Icon name="open" size={16} class="transition-transform group-has-[:popover-open]/profile:rotate-180" />
        </span>
      </button>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        <h1
          class="min-w-0 text-2xl leading-8 font-bold tracking-tight [overflow-wrap:anywhere] md:text-3xl md:leading-9"
        >
          {name}
        </h1>
        {#if ownPage !== undefined}
          <!-- The other view of the member's own page: the public preview, or back to editing. -->
          {#if previewing}
            <Button
              href={resolve("/(app)/me/@[actor=actor]", { actor: ownPage })}
              variant="ghost"
              size="sm"
              class="text-muted-foreground shrink-0">Back to editing</Button
            >
          {:else}
            <Button
              href="{resolve('/(app)/me/@[actor=actor]', { actor: ownPage })}?view=public"
              variant="ghost"
              size="sm"
              class="text-muted-foreground shrink-0">View as public</Button
            >
          {/if}
        {/if}
      </div>
    </div>
    {#if aside && children}
      <div class="flex min-h-16 min-w-0 items-stretch md:min-h-20">
        {@render children()}
      </div>
    {/if}
  </header>
  <section
    id={panelId}
    popover="auto"
    aria-labelledby={titleId}
    class="bg-popover text-popover-foreground m-0 w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-lg border p-5 shadow-md open:flex [position-anchor:--profile-avatar] [position-area:bottom_span-right]"
  >
    <div class="flex items-center justify-between gap-3">
      <h2 id={titleId} class="text-muted-foreground font-mono text-xs tracking-wider uppercase">About</h2>
      <div class="-me-2 flex items-center gap-1">
        {#if editHref !== undefined}
          <Button href={editHref} variant="ghost" size="icon-sm" class="text-muted-foreground">
            <Icon name="edit" size={16} label="Edit profile" />
          </Button>
        {/if}
        <Button
          variant="ghost"
          size="icon-sm"
          popovertarget={panelId}
          popovertargetaction="hide"
          class="text-muted-foreground"
        >
          <Icon name="close" size={16} label="Close" />
        </Button>
      </div>
    </div>
    {#if description}
      <p class="text-lg leading-7 font-semibold [overflow-wrap:anywhere] whitespace-pre-line">{description}</p>
    {/if}
    <dl class="m-0 text-sm">
      {#if handle}
        <div class={row}>
          <dt class={term}>Handle</dt>
          <dd class="m-0 min-w-0 font-mono [overflow-wrap:anywhere]">{handle}</dd>
        </div>
      {/if}
      <div class={row}>
        <dt class={term}>DID</dt>
        <dd class="m-0 min-w-0"><code class="font-mono text-xs leading-[22px] break-all">{did}</code></dd>
      </div>
    </dl>
  </section>
</div>
