<script lang="ts">
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import NewMemberTag from "#lib/profile/new-member-tag.svelte";
  import type { Snippet } from "svelte";
  import IconButton from "#lib/components/icon-button.svelte";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import ShareButton from "#lib/profile/share-button.svelte";
  import AvatarPicker from "#lib/components/avatar/avatar-picker.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { NativePopover } from "@unset-sh/ui/components/native-popover/index.js";
  import * as CodeBlock from "@unset-sh/ui/components/ui/code-block/index.js";

  let {
    name,
    handle,
    lastHandle,
    did,
    description,
    editHref,
    editing = false,
    ownPage,
    origin,
    avatar,
    version,
    actions,
    shared = true,
    viewingAs,
    newMember = false,
  }: {
    name: string;
    handle?: string | undefined;
    /** What `handle` was, while it can't be checked: shown, never linked. */
    lastHandle?: string | undefined;
    did: string;
    description?: string | undefined;
    editHref?: string | undefined;
    /** The owner's editor is showing: the pencil leads back to viewing. */
    editing?: boolean;
    /** The member's own page, to offer the owner controls; the editor is addressed like the public page. */
    ownPage?: boolean;
    /** This site's origin, on the member's own page: their public address shows, with a copy button. */
    origin?: string;
    /** The CID of the picture the member chose as their avatar; absent shows the generated one. */
    avatar?: string | undefined;
    /** On the member's own page: the version of the profile shown, which a new avatar is saved over. */
    version?: string | undefined;
    /** A visitor's actions (follow, friendship, message, share, more), at the far end of the header. */
    actions?: Snippet;
    /** False when the member's page is not shown to everyone: the copied address then says it adds no one. */
    shared?: boolean;
    /** The audience the owner is previewing their page as, if any. */
    viewingAs?: string | undefined;
    /** A new member, still under the new-account limits. */
    newMember?: boolean;
  } = $props();

  // The public page's address names the handle, as profilePath (routes/(app)/@[actor=actor]/path.ts) does.
  const publicActor = $derived(handle && handle !== "handle.invalid" ? handle : did);

  const shownHandle = $derived(handle ?? lastHandle);

  const panelId = $props.id();
  const titleId = `${panelId}-title`;
  const term = "font-mono text-xs leading-[22px] tracking-wider text-muted-foreground uppercase";
  const row = "flex items-baseline justify-between gap-3 border-t py-2 first:border-t-0 first:pt-0";
  const viewAsId = `${panelId}-view-as`;
  const VIEW_AS = [
    ["public", "Public", "Public content only"],
    ["followers", "Follower", "Public + follower content"],
    ["friends", "Friend", "Public + follower + friend content"],
    ["chosen", "Close friend", "Public + follower + friend + close-friend content"],
    ["me", "Me", "Everything, including Only me"],
  ] as const;
</script>

<div class="group/profile">
  <!-- Brand's profile header: the avatar, the name with the handle under it, and the owner's controls or a visitor's actions at the far end. -->
  <header data-profile-header>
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
        <Icon
          name="open"
          size={16}
          class="transition-transform group-has-[[data-about]:popover-open]/profile:rotate-180"
        />
      </span>
    </button>
    <div class="min-w-0">
      <h1
        dir="auto"
        class="min-w-0 text-2xl leading-8 font-bold tracking-tight [overflow-wrap:anywhere] md:text-3xl md:leading-9"
      >
        {name}
        <OfficialBadge {did} size={20} />
        <NewMemberTag show={newMember} />
      </h1>
      {#if origin !== undefined}
        <p data-profile-handle class="flex items-center gap-1">
          <a data-role="text-link" href={resolve("/(app)/@[actor=actor]", { actor: publicActor })}
            >{new URL(origin).host}/@{publicActor}</a
          >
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
      {:else if shownHandle}
        <p data-profile-handle>@{shownHandle}</p>
      {/if}
    </div>
    {#if ownPage}
      {@const editorHref = resolve("/(app)/me/@[actor=actor]", { actor: publicActor })}
      <!-- Owner controls: settings, the pencil that toggles editing, and View as. Visitors never get them. -->
      <div class="ms-auto flex shrink-0 items-center gap-1 [anchor-name:--owner-controls]" data-owner-controls>
        <IconButton
          href={resolve("/(app)/settings/profile")}
          variant="ghost"
          icon="settings"
          label="Name and picture"
        />
        <IconButton
          href={editing ? resolve("/(app)/@[actor=actor]", { actor: publicActor }) : editorHref}
          data-sveltekit-preload-data="hover"
          variant={editing ? "secondary" : "ghost"}
          icon="edit"
          label={editing ? "Stop editing" : "Edit page"}
        />
        {#if shared}<ShareButton url={new URL(`/@${publicActor}`, page.url.origin).href} {name} />{/if}
        <IconButton
          variant={viewingAs === undefined ? "ghost" : "secondary"}
          popovertarget={viewAsId}
          icon="show"
          label="View as"
        />
      </div>
      <NativePopover
        id={viewAsId}
        role="navigation"
        aria-labelledby="{viewAsId}-title"
        class="w-80 max-w-[calc(100vw-2rem)] gap-1 p-2 [position-anchor:--owner-controls] [position-area:bottom_span-left]"
      >
        <h2 id="{viewAsId}-title" class="px-2 pt-1 text-base font-medium">View as</h2>
        <p class="text-muted-foreground px-2 pb-1 text-sm">Preview what someone else can see.</p>
        {#each VIEW_AS as [audience, label, reach] (audience)}
          <a
            href="{editorHref}?view=public&as={audience}"
            aria-current={viewingAs === audience ? "page" : undefined}
            class="rounded-md px-2 py-1.5 text-inherit no-underline hover:bg-muted focus-visible:bg-muted aria-[current=page]:bg-muted"
          >
            <span class="block text-sm font-medium">{label}</span>
            <span class="text-muted-foreground block text-xs">{reach}</span>
          </a>
        {/each}
      </NativePopover>
    {:else if actions !== undefined}
      <div
        class="ms-auto flex shrink-0 flex-wrap items-center gap-1 has-[[data-confirm-inline]]:basis-full has-[[data-confirm-inline]]:justify-end"
      >
        {@render actions()}
      </div>
    {/if}
  </header>
  {#if description}
    <p dir="auto" class="mt-3 max-w-prose [overflow-wrap:anywhere] whitespace-pre-line">{description}</p>
  {/if}
  <NativePopover
    id={panelId}
    data-about
    aria-labelledby={titleId}
    class="w-80 max-w-[calc(100vw-2rem)] gap-3 p-5 text-base [position-anchor:--profile-avatar] [position-area:bottom_span-right]"
  >
    <div class="flex items-center justify-between gap-3">
      <h2 id={titleId} class="text-muted-foreground font-mono text-xs tracking-wider uppercase">About</h2>
      <div class="-me-2 flex items-center gap-1">
        {#if editHref !== undefined}
          <IconButton href={editHref} variant="ghost" class="text-muted-foreground" icon="edit" label="Edit page" />
        {/if}
        <!-- Not an IconButton: its tooltip opens on focus and Bits UI's escape layer then swallows Escape. -->
        <Button
          variant="ghost"
          size="icon-sm"
          popovertarget={panelId}
          popovertargetaction="hide"
          class="text-muted-foreground"
        >
          <Icon name="close" label="Close" />
        </Button>
      </div>
    </div>
    {#if editHref !== undefined}
      <AvatarPicker chosen={avatar !== undefined} {version} />
    {/if}
    <dl class="m-0 text-sm">
      {#if shownHandle}
        <div class={row}>
          <dt class={term}>Handle</dt>
          <dd class="m-0 min-w-0 font-mono [overflow-wrap:anywhere]">{shownHandle}</dd>
        </div>
      {/if}
    </dl>
  </NativePopover>
</div>
