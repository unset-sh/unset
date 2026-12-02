<script lang="ts">
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileCard from "#lib/components/profile/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/profile/cards/bodies.ts";
  import { cardName } from "#lib/components/profile/cards/registry.ts";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const rulesOf = (card: PublicCard) => CARD_TYPES[card.kind];
  const placed = $derived(arrange(data.cards, (card) => card.layout ?? null, rulesOf));
</script>

<div class="flex flex-col gap-4">
  <ProfileHeader
    name={data.name}
    handle={data.profile.handle}
    did={data.profile.did}
    description={data.profile.description}
    avatar={data.profile.avatar}
  />
  {#if data.restricted}
    <p>{data.name} keeps this page private. {data.signedIn ? "" : "Signing in may show more."}</p>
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
