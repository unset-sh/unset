<script lang="ts">
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileCard from "#lib/components/profile/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/profile/cards/bodies.ts";
  import { cardName } from "#lib/components/profile/cards/registry.ts";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import RelationActions from "#lib/components/profile/relation-actions.svelte";
  import { messageHref } from "#lib/shell/dock.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const rulesOf = (card: PublicCard) => CARD_TYPES[card.kind];
  const placed = $derived(arrange(data.cards, (card) => card.layout ?? null, rulesOf));
  // Only on a profile this member may read that is not their own; the API decides who may be messaged.
  const message = $derived(
    messageHref({ chat: data.shell.chat, viewer: data.ownActor, did: data.profile.did, restricted: data.restricted }),
  );
</script>

<div class="flex flex-col gap-4">
  <ProfileHeader
    name={data.name}
    handle={data.profile.handle}
    did={data.profile.did}
    description={data.profile.description}
    avatar={data.profile.avatar}
    message={message ?? undefined}
  />
  {#if data.relations !== null}
    <RelationActions
      did={data.profile.did}
      name={data.name}
      follow={data.relations.follow}
      friend={data.relations.friend}
      error={form && "error" in form ? form.error : undefined}
    />
  {/if}
  {#if data.restricted}
    <p role="status">
      {#if data.relations?.follow === "pending" || data.relations?.friend === "pending"}
        Your request is waiting for {data.name} to approve it. Their page shows here once they do.
      {:else if data.signedIn}
        {data.name} keeps this page for some people only. Ask to follow to see it once they approve.
      {:else}
        {data.name} keeps this page for some people only. Signing in may show more.
      {/if}
    </p>
  {/if}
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
</div>
<p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
