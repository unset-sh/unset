<!-- The page as an audience sees it, with the banner that says who and what they see. -->
<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { CARD_TYPES } from "@unset-sh/card-grid";
  import type { PublicCard } from "#lib/card-board/cards.ts";
  import { arrange, type Shown } from "#lib/card-board/layout.ts";
  import CardBoard from "#lib/components/cards/card-board.svelte";
  import { levelName } from "#lib/page-editor/card-actions.ts";
  import { NEW_TAB_NOTE } from "#lib/components/cards/bodies.ts";
  import ProfileCard from "#lib/components/cards/profile-card.svelte";
  import { cardName } from "#lib/components/cards/registry.ts";
  import type { PageProps } from "./$types";

  let { data, owner }: { data: PageProps["data"]; owner: string } = $props();

  /** The preview banner's words for each audience: who, and what they see (access is cumulative). */
  const PREVIEWS = {
    public: ["Public", "Public content"],
    followers: ["Follower", "Public + Follower content"],
    friends: ["Friend", "Public + Follower + Friend content"],
    chosen: ["Close friend", "Public + Follower + Friend + Close-friend content"],
    me: ["Me", "Everything, including Only me"],
  } as const;

  const publicRules = (card: PublicCard) => CARD_TYPES[card.kind];
  const publicPlaced = $derived(arrange(data.publicCards, (card) => card.layout ?? null, publicRules));
  const [who, reach] = $derived(PREVIEWS[data.previewAs ?? "public"]);
</script>

<div role="status" class="bg-card flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border px-3 py-2 text-sm">
  <span class="font-medium">Viewing as {who}</span>
  <span class="text-muted-foreground">{reach}</span>
  <a
    data-role="text-link"
    class="ms-auto text-inherit"
    href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor ?? "" })}>Exit preview</a
  >
</div>
{#if data.restricted && data.pageLevel !== null}
  <p role="status">Your page is for {levelName(data.pageLevel).toLowerCase()}, so this audience sees no cards.</p>
{/if}
{#if data.publicCards.length > 0}
  <CardBoard placed={publicPlaced} rulesOf={publicRules} keyOf={(_: unknown, index: number) => index}>
    {#snippet cell({ item, position, count, place }: Shown<PublicCard>)}
      <ProfileCard card={item} label="{cardName(item.kind)}, {position + 1} of {count}" size={place} {owner} />
    {/snippet}
  </CardBoard>
  <p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
{:else}
  <p>No cards are visible to this audience.</p>
{/if}
