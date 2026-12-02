<script lang="ts">
  import { resolve } from "$app/paths";
  import GeneratedAvatar from "#lib/components/avatar/generated-avatar.svelte";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";

  let {
    name,
    handle,
    did,
    description,
    editHref,
    /** Whether the public preview is showing rather than the editor. */
    previewing = false,
    ownPage,
  }: {
    name: string;
    handle?: string;
    did: string;
    description?: string;
    editHref?: string;
    previewing?: boolean;
    /** The member's own page (`/me/@<actor>`), to offer its other view: the public preview, or editing. */
    ownPage?: string;
  } = $props();

  const panelId = $props.id();
  const titleId = `${panelId}-title`;
  const term = "font-mono text-xs leading-[22px] tracking-wider text-muted-foreground uppercase";
  const row = "flex items-baseline justify-between gap-3 border-t py-2 first:border-t-0 first:pt-0";
</script>

<div class="group/profile">
  <header class="flex flex-wrap items-center gap-4 md:gap-5">
    <div class="flex min-w-0 items-center gap-4 md:gap-5">
      <!-- A native popover: the button toggles it, Esc and a click outside close it (HTML popover, "auto"). -->
      <button
        type="button"
        popovertarget={panelId}
        popovertargetaction="toggle"
        aria-label="About {name}"
        class="relative flex shrink-0 cursor-pointer rounded-xl [anchor-name:--profile-avatar] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <GeneratedAvatar {did} size={64} class="md:size-20" />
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
          <!-- The two views of the member's own page: each is a link, and the one showing is marked as the current page. -->
          <nav aria-label="Page view" class="bg-muted flex shrink-0 gap-0.5 rounded-lg p-0.5">
            <Button
              href={resolve("/(app)/me/@[actor=actor]", { actor: ownPage })}
              variant={previewing ? "ghost" : "secondary"}
              size="sm"
              aria-current={previewing ? undefined : "page"}><Icon name="edit" size={16} />Edit</Button
            >
            <Button
              href="{resolve('/(app)/me/@[actor=actor]', { actor: ownPage })}?view=public"
              variant={previewing ? "secondary" : "ghost"}
              size="sm"
              aria-current={previewing ? "page" : undefined}><Icon name="show" size={16} />Public</Button
            >
          </nav>
        {/if}
      </div>
    </div>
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
