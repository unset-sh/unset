<script lang="ts">
  import type { Snippet } from "svelte";
  import { goto } from "$app/navigation";
  import { DropdownMenu } from "bits-ui";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button, buttonVariants } from "#lib/components/ui/button/index.js";
  import { cn } from "#lib/utils.js";

  let {
    name,
    letter,
    handle,
    did,
    description,
    editHref,
    /** Closed while editing. Open while a view other than editing is showing. */
    previewing = false,
    views = [],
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
    views?: { href: string; label: string; current?: boolean }[];
    /** The right half of the header, beside the name. */
    aside?: boolean;
    children?: Snippet;
  } = $props();

  const panelId = $props.id();
  const titleId = `${panelId}-title`;
  const term = "font-mono text-xs leading-[22px] tracking-wider text-muted-foreground uppercase";
  const row = "flex items-baseline justify-between gap-3 border-t py-2 first:border-t-0 first:pt-0";
</script>

<header class={aside ? "grid grid-cols-2 items-center gap-4 md:gap-5" : "flex flex-wrap items-center gap-4 md:gap-5"}>
  <div class="flex min-w-0 items-center gap-4 md:gap-5">
  <div class="avatar-anchor relative shrink-0">
    <button
      type="button"
      aria-label="About {name}"
      class="bg-muted text-muted-foreground flex size-16 cursor-default items-center justify-center rounded-xl text-2xl font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:size-20 md:text-3xl"
    >
      <span aria-hidden="true">{letter}</span>
    </button>
    <div class="profile-hover">
      <section aria-labelledby={titleId} class="bg-popover text-popover-foreground w-80 max-w-[min(20rem,calc(100vw-2rem))] rounded-lg p-4 text-sm shadow-md ring-1 ring-foreground/10">
        <div class="flex items-center justify-between gap-3">
          <h2 id={titleId} class="text-muted-foreground font-mono text-xs tracking-wider uppercase">About</h2>
          {#if editHref !== undefined}
            <Button href={editHref} variant="ghost" size="icon-sm" class="text-muted-foreground -me-2">
              <Icon name="edit" size={16} label="Edit profile" />
            </Button>
          {/if}
        </div>
        {#if description}
          <p class="mt-2 text-base leading-6 font-semibold [overflow-wrap:anywhere] whitespace-pre-line">{description}</p>
        {/if}
        <dl class="m-0 mt-3">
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
  </div>
  <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
    <h1 class="min-w-0 text-2xl leading-8 font-bold tracking-tight [overflow-wrap:anywhere] md:text-3xl md:leading-9">
      {name}
    </h1>
    {#if views.length > 0}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger class={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "text-muted-foreground shrink-0")}>
          <Icon name={previewing ? "show" : "hide"} size={16} label="Views" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="cn-dropdown-menu-content z-50 w-56" side="bottom" align="start" sideOffset={4}>
            {#each views as view (view.href)}
              <DropdownMenu.Item
                class="cn-dropdown-menu-item"
                aria-current={view.current ? "page" : undefined}
                onSelect={() => {
                  if (!view.current) void goto(view.href);
                }}
              >
                {view.label}
              </DropdownMenu.Item>
            {/each}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    {/if}
  </div>
  </div>
  {#if aside && children}
    <div class="flex h-16 min-w-0 items-stretch md:h-20">
      {@render children()}
    </div>
  {/if}
</header>

<style>
  /* The panel hangs off the avatar and stays open while the pointer crosses the gap. */
  .profile-hover {
    position: absolute;
    z-index: 30;
    top: 100%;
    left: 0;
    padding-top: 0.5rem;
    visibility: hidden;
    opacity: 0;
  }

  .avatar-anchor:hover > .profile-hover,
  .avatar-anchor:focus-within > .profile-hover {
    visibility: visible;
    opacity: 1;
  }
</style>
