<!--
  The cards only the member can settle, above the board: a change to fewer people left two versions of a card that
  differ, another app opened it again, or its deletion was refused. Nobody new sees any of them until the member
  chooses. Also a card whose deletion is still being tried, which the member may keep after all, one that is still being
  moved to fewer people, and pictures that are still public though no public card shows them.
-->
<script lang="ts">
  import { refreshAll } from "$app/navigation";
  import { type OwnedCard } from "#lib/card-board/cards.ts";
  import ProfileCard from "#lib/components/cards/profile-card.svelte";
  import { cardName } from "#lib/components/cards/registry.ts";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { levelName, PRIVACY_NAMES } from "./card-actions.ts";
  import { setPrivacy } from "./card-privacy.ts";
  import type { Draft } from "./drafts.ts";
  import { type PicturesLeft, PICTURES_PUBLIC, type PicturesStay, picturesStayText } from "./pictures-public.ts";
  import { PUT_BACK, PUT_BACK_TITLE } from "./put-back.ts";
  import { CARD_MOVING, notOnlyYet } from "./still-moving.ts";

  let {
    drafts,
    versions,
    picturesPublic = false,
    picturesStay,
    picturesRetried = false,
    owner,
    member,
    announce,
    onleft,
    ondelete,
  }: {
    drafts: readonly Draft[];
    /** The public copy of each card whose private one is on the board. */
    versions: readonly OwnedCard[];
    /** Pictures no public card shows can still be opened by anyone. */
    picturesPublic?: boolean;
    /** Some of those are another app's that unset cannot make private, and where the member can delete them. */
    picturesStay?: PicturesStay | undefined;
    /** The last try could not read one of those. */
    picturesRetried?: boolean;
    owner: string;
    /** Whom the editor was opened by. */
    member: string | null;
    announce: (message: string) => unknown;
    /** Keeps what a card's change left public. */
    onleft: (answer: PicturesLeft) => unknown;
    /** Deletes the card with the next save. */
    ondelete: (draft: Draft) => unknown;
  } = $props();

  const waiting = $derived(
    drafts
      .filter((draft) => (draft.unfinished === "conflict" || draft.deleting) && !draft.deleted)
      .map((draft) => ({ draft, other: versions.find((version) => version.rkey === draft.rkey) })),
  );
  const moving = $derived(drafts.filter((draft) => draft.unfinished === "moving" && !draft.deleting && !draft.deleted));
  let busy = $state(false);

  /** The level on the card, as the menu can send it; one it no longer offers is kept to the member. */
  const levelOf = (draft: Draft) =>
    draft.visibility === null || draft.visibility === undefined
      ? null
      : (PRIVACY_NAMES.find(([value]) => value === draft.visibility)?.[0] ?? "only-me");

  async function keep(draft: Draft, cid: string) {
    busy = true;
    const done = await setPrivacy(member, draft, levelOf(draft), cardName(draft.card.kind), announce, onleft, cid);
    if (done) await refreshAll();
    busy = false;
  }
</script>

{#if picturesPublic}
  <Alert.Root role="status">
    <Alert.Title>Some pictures are still public</Alert.Title>
    <Alert.Description>{PICTURES_PUBLIC}</Alert.Description>
  </Alert.Root>
{/if}
{#if picturesStay !== undefined}
  <Alert.Root role="status">
    <Alert.Title>{picturesRetried ? "Some pictures are still public" : "Some pictures stay public"}</Alert.Title>
    <Alert.Description>{picturesStayText(picturesStay, picturesRetried)}</Alert.Description>
  </Alert.Root>
{/if}
{#each moving as draft (draft.id)}
  <Alert.Root role="status">
    <Alert.Title>{cardName(draft.card.kind)}: {notOnlyYet(draft.visibility ?? null)}</Alert.Title>
    <Alert.Description>{CARD_MOVING}</Alert.Description>
  </Alert.Root>
{/each}
{#if waiting.some(({ draft }) => draft.putBack)}
  <Alert.Root role="status">
    <Alert.Title>{PUT_BACK_TITLE}</Alert.Title>
    <Alert.Description>{PUT_BACK}</Alert.Description>
  </Alert.Root>
{/if}
{#each waiting as { draft, other } (draft.id)}
  {@const name = cardName(draft.card.kind)}
  <Alert.Root role="status">
    {#if other === undefined && draft.deleting}
      <Alert.Title>{name}: not deleted yet</Alert.Title>
      <Alert.Description>
        {#if draft.unfinished === "moving"}
          You deleted it, and unset shows it to nobody else. Your account provider hasn't deleted it yet, so unset keeps
          trying.
        {:else}
          You deleted it, and unset shows it to nobody else. Your account provider refused, or never said that it is
          gone, so unset stopped trying.
        {/if}
        <div class="flex flex-wrap gap-2">
          {#if draft.unfinished === "conflict"}
            <Button type="button" size="sm" disabled={busy} onclick={() => void ondelete(draft)}>Delete it again</Button
            >
          {/if}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => void keep(draft, draft.cid)}>Show it again</Button
          >
        </div>
      </Alert.Description>
    {:else if other === undefined}
      <Alert.Title>{name}: choose who sees it</Alert.Title>
      <Alert.Description>
        {#if draft.putBack}
          You had closed or deleted it, and it is on your server again.
        {:else}
          It was opened to more people outside unset, or a change here didn't finish.
        {/if} Until you choose from its menu,
        {#if draft.visibility === "public"}
          unset doesn't show it to everyone.
        {:else}
          unset shows it to {levelName(draft.visibility ?? "only-me").toLowerCase()} at most.
        {/if}
      </Alert.Description>
    {:else}
      <Alert.Title>{name}: two versions</Alert.Title>
      <Alert.Description>
        It changed while it was being made private. unset shows it only to you until you choose one, but others may
        still see the other version outside unset. The one you don't choose is deleted.
        {#if other.kind !== "unknown"}
          <div class="my-2 w-full max-w-sm" data-other-version>
            <ProfileCard card={other} label="The other version" size={{ w: 2, h: 2 }} {owner} editing />
          </div>
        {/if}
        <div class="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} onclick={() => void keep(draft, draft.cid)}
            >Keep the one on your page</Button
          >
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onclick={() => void keep(draft, other.cid)}>Keep this one</Button
          >
        </div>
      </Alert.Description>
    {/if}
  </Alert.Root>
{/each}
