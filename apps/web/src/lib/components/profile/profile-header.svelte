<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import { resolve } from "$app/paths";
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as CodeBlock from "@unset-sh/ui/components/ui/code-block/index.js";

  let {
    name,
    handle,
    did,
    description,
    editHref,
    /** Whether the public preview is showing rather than the editor. */
    previewing = false,
    ownPage,
    origin,
    avatar,
    message,
    shared = true,
    previewAs,
  }: {
    name: string;
    handle?: string;
    did: string;
    description?: string;
    editHref?: string;
    previewing?: boolean;
    /** The member's own page (`/me/@<actor>`), to offer its other view: the public preview, or editing. */
    ownPage?: string;
    /** This site's origin, on the member's own page: their public address shows, with a copy button. */
    origin?: string;
    /** The CID of the picture the member chose as their avatar; absent shows the generated one. */
    avatar?: string;
    /** The chat with this member (#lib/shell/dock.ts messageHref); the shell opens it in the chat box when it can. */
    message?: string;
    /** False when the member's page is not shown to everyone: the copied address then says it adds no one. */
    shared?: boolean;
    /** While previewing, who the preview is for: each audience the member can preview as. */
    previewAs?: { readonly label: string; readonly audience: string; readonly current: boolean }[];
  } = $props();

  // The public page's address names the handle, as profilePath (routes/(app)/@[actor=actor]/path.ts) does.
  const publicActor = $derived(handle && handle !== "handle.invalid" ? handle : did);

  const panelId = $props.id();
  const titleId = `${panelId}-title`;
  const term = "font-mono text-xs leading-[22px] tracking-wider text-muted-foreground uppercase";
  const row = "flex items-baseline justify-between gap-3 border-t py-2 first:border-t-0 first:pt-0";
  const segment =
    "rounded-[calc(var(--radius-md)-2px)] border border-transparent aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-sm dark:aria-[current=page]:bg-muted";
</script>

<div class="group/profile">
  <!-- Brand's profile header: the avatar, the name with the handle under it, and the view switch at the far end. -->
  <header data-profile-header>
    <!-- A native popover: the button toggles it, Esc and a click outside close it (HTML popover, "auto"). -->
    <button
      type="button"
      popovertarget={panelId}
      popovertargetaction="toggle"
      aria-label="About {name}"
      class="relative flex shrink-0 cursor-pointer rounded-xl [anchor-name:--profile-avatar] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <MemberAvatar {did} size={64} avatar={avatar ?? null} class="md:size-20" />
      <span
        aria-hidden="true"
        class="bg-card text-foreground absolute -end-0.5 -bottom-0.5 flex size-6 items-center justify-center rounded-full border-2 border-background"
      >
        <Icon name="open" size={16} class="transition-transform group-has-[:popover-open]/profile:rotate-180" />
      </span>
    </button>
    <div class="min-w-0">
      <h1 class="min-w-0 text-2xl leading-8 font-bold tracking-tight [overflow-wrap:anywhere] md:text-3xl md:leading-9">
        {name}
      </h1>
      {#if origin !== undefined}
        <p data-profile-handle class="flex items-center gap-1">
          <a href={resolve("/(app)/@[actor=actor]", { actor: publicActor })}>{new URL(origin).host}/@{publicActor}</a>
          <CodeBlock.CopyButton
            type="button"
            value={new URL(`/@${publicActor}`, origin).href}
            aria-label="Copy your page's address"
          />
        </p>
        {#if !shared}
          <p class="text-sm text-muted-foreground">
            Only your page's audience can open this link. Sharing it adds no one.
          </p>
        {/if}
      {:else if handle}
        <p data-profile-handle>@{handle}</p>
      {/if}
    </div>
    {#if message !== undefined}
      <Button href={message} variant="outline" size="sm" class="shrink-0"
        ><Icon name="comment" size={16} />Message</Button
      >
    {/if}
    {#if ownPage !== undefined}
      <!-- The two views of the member's own page: each is a link, and the one showing is marked as the current page.
           A segmented control: the current view rises off its track as brand's tabs do (accent/card track, card/muted segment), never secondary on muted. -->
      <div class="flex shrink-0 flex-col items-end gap-1.5">
        <nav
          aria-label="Page view"
          data-view-switch
          class="bg-accent dark:bg-card flex shrink-0 gap-0.5 rounded-md p-0.5"
        >
          <Button
            href={resolve("/(app)/me/@[actor=actor]", { actor: ownPage })}
            variant="ghost"
            size="sm"
            class={segment}
            aria-current={previewing ? undefined : "page"}><Icon name="edit" size={16} />Edit</Button
          >
          <Button
            href="{resolve('/(app)/me/@[actor=actor]', { actor: ownPage })}?view=public"
            variant="ghost"
            size="sm"
            class={segment}
            aria-current={previewing ? "page" : undefined}><Icon name="show" size={16} />Preview</Button
          >
        </nav>
        {#if previewing && previewAs !== undefined}
          <nav aria-label="Preview as" class="flex flex-wrap items-center justify-end gap-0.5 text-xs">
            <span class="text-muted-foreground me-1">As</span>
            {#each previewAs as option (option.audience)}
              <a
                href="{resolve('/(app)/me/@[actor=actor]', { actor: ownPage })}?view=public&as={option.audience}"
                aria-current={option.current ? "page" : undefined}
                class="rounded px-1.5 py-0.5 text-muted-foreground no-underline hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-foreground"
                >{option.label}</a
              >
            {/each}
          </nav>
        {/if}
      </div>
    {/if}
  </header>
  {#if description}
    <p class="mt-3 max-w-prose [overflow-wrap:anywhere] whitespace-pre-line">{description}</p>
  {/if}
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
          <IconButton href={editHref} variant="ghost" class="text-muted-foreground" icon="edit" label="Edit profile" />
        {/if}
        <IconButton
          variant="ghost"
          popovertarget={panelId}
          popovertargetaction="hide"
          class="text-muted-foreground"
          icon="close"
          label="Close"
        />
      </div>
    </div>
    {#if editHref !== undefined}
      <AvatarPicker chosen={avatar !== undefined} />
    {/if}
    <dl class="m-0 text-sm">
      {#if handle}
        <div class={row}>
          <dt class={term}>Handle</dt>
          <dd class="m-0 min-w-0 font-mono [overflow-wrap:anywhere]">{handle}</dd>
        </div>
      {/if}
    </dl>
  </section>
</div>
