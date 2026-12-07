<script lang="ts">
  import { page } from "$app/state";
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileCard from "#lib/components/profile/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/profile/cards/bodies.ts";
  import { cardName } from "#lib/components/profile/cards/registry.ts";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import RelationActions from "#lib/components/profile/relation-actions.svelte";
  import SafetyMenu from "#lib/components/profile/safety-menu.svelte";
  import ShareButton from "#lib/components/profile/share-button.svelte";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { messageHref } from "#lib/shell/dock.ts";
  import CommunityMembers from "#lib/components/community/community-members.svelte";
  import CommunityNav from "#lib/components/community/community-nav.svelte";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const rulesOf = (card: PublicCard) => CARD_TYPES[card.kind];
  // What the last block, mute or report did, read out from the status line below.
  const status = $derived.by(() => {
    if (!form || "error" in form) return "";
    if ("reported" in form) return "Thanks. Your report was sent to unset's moderators.";
    if (!("on" in form)) return "";
    if (form.kind === "mute") return form.on ? `${data.name} is muted.` : `${data.name} is unmuted.`;
    if (form.kind === "block") return form.on ? `${data.name} is blocked.` : `${data.name} is unblocked.`;
    return "";
  });
  const blocked = $derived(data.relations?.blocked === true);
  // A member the viewer blocked is hidden from them: their page shows no cards until they unblock.
  const placed = $derived(arrange(blocked ? [] : data.cards, (card) => card.layout ?? null, rulesOf));
  // On any profile but their own, private ones too; the API decides who may be messaged.
  const message = $derived(messageHref({ chat: data.shell.chat, viewer: data.ownActor, did: data.profile.did }));
</script>

<div class="flex flex-col gap-4">
  {#if data.community !== null}
    <CommunityNav
      actor={data.profile.handle ?? data.profile.did}
      current={data.tab}
      member={data.community.viewerRole !== null}
    />
  {/if}
  <ProfileHeader
    name={data.name}
    handle={data.profile.handle}
    did={data.profile.did}
    description={data.profile.description}
    avatar={data.profile.avatar}
    message={blocked || data.community !== null ? undefined : (message ?? undefined)}
  />
  {#if data.community !== null}
    <p class="text-muted-foreground -mt-2 font-mono text-xs">
      {data.community.count}
      {data.community.count === 1 ? "member" : "members"}
    </p>
    {#if data.tab === "members" && data.community.viewerRole !== null}
      <CommunityMembers
        community={data.profile.did}
        name={data.name}
        members={data.community.members}
        count={data.community.count}
        viewer={data.viewerDid}
        viewerRole={data.community.viewerRole}
        error={form && "error" in form && form.kind === "member" ? form.error : undefined}
      />
    {:else}
      <div class="flex items-center gap-2"><ShareButton url={page.url.href} name={data.name} /></div>
    {/if}
  {:else if data.relations === null}
    <div class="flex items-center gap-2"><ShareButton url={page.url.href} name={data.name} /></div>
  {:else}
    <div class="flex flex-wrap items-center gap-2">
      {#if blocked}
        <p class="text-muted-foreground text-sm">
          You blocked {data.name}. They can't see your pages for followers, friends or close friends.
        </p>
      {:else}
        {#if data.relations.muted}
          <Badge variant="secondary">Muted</Badge>
        {/if}
        <RelationActions
          did={data.profile.did}
          name={data.name}
          follow={data.relations.follow}
          friend={data.relations.friend}
          error={form && "error" in form && form.kind !== "report" ? form.error : undefined}
        />
      {/if}
      <ShareButton url={page.url.href} name={data.name} />
      <div class="ms-auto">
        <SafetyMenu
          did={data.profile.did}
          name={data.name}
          {blocked}
          muted={data.relations.muted}
          reportError={form && "error" in form && form.kind === "report" ? form.error : undefined}
        />
      </div>
    </div>
    <p role="status" class="empty:hidden text-sm">
      {status}
    </p>
  {/if}
  {#if blocked}
    <!-- Nothing more of a blocked member is shown. -->
  {:else if data.restricted}
    <p role="status">
      {#if data.relations?.follow === "pending" || data.relations?.friend === "pending"}
        Your request is waiting for {data.name} to approve it. Their page shows here once they do.
      {:else if data.relations?.follow === "accepted" || data.relations?.friend === "accepted"}
        {data.name} shares this page with a smaller group than the one you are in.
      {:else if data.signedIn}
        {data.name} keeps this page for some people only. If they share it with followers, following them shows it.
      {:else}
        {data.name} keeps this page for some people only. Signing in may show more.
      {/if}
    </p>
  {/if}
  {#if data.tab === "overview"}
    <CardBoard {placed} {rulesOf} keyOf={(_: unknown, index: number) => index}>
      {#snippet cell({ item, position, count, place }: Shown<PublicCard>)}
        <ProfileCard
          card={item}
          label="{cardName(item.kind)}, {position + 1} of {count}"
          size={place}
          owner={data.profile.did}
        />
      {/snippet}
    </CardBoard>
  {/if}
</div>
<p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
