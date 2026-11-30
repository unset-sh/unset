<script lang="ts">
  import { tick, untrack } from "svelte";
  import { enhance } from "$app/forms";
  import { beforeNavigate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Icon } from "#lib/components/icon/index.js";
  import CardCell from "#lib/components/profile/card-cell.svelte";
  import CardGrid from "#lib/components/profile/card-grid.svelte";
  import CardMenu from "#lib/components/profile/card-menu.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import { TextCard } from "#lib/components/ui/text-card/index.ts";
  import { arrange, layoutField, type Move } from "#lib/page-grid.ts";
  import type { PageProps, SubmitFunction } from "./$types";
  import {
    type Draft,
    type SavedCard,
    type Sent,
    draftsAfterReload,
    draftsAfterSave,
    edited,
    layoutsAfterMove,
    newDraft,
    openedDraft,
    saveBytes,
    shown,
    toSend,
  } from "./drafts.ts";
  import { MAX_SAVE_BYTES } from "./limits.ts";

  let { data, form }: PageProps = $props();

  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });

  /** Plain counter for the ids of cards not saved yet; never read by the template. */
  let nextDraft = 0;
  const blank = (): Draft => newDraft(`draft-${nextDraft++}`);
  const opened = (cards: readonly SavedCard[]): Draft[] => (cards.length > 0 ? cards.map(openedDraft) : [blank()]);

  /** The cards as the member edits them. They outlive a reload of the page's data, which never drops typed words. */
  let documents = $state<Draft[]>(untrack(() => opened(data.documents)));
  /** What the save that is out sent for each card, by draft id; null when no save is out. */
  let saving = $state.raw<ReadonlyMap<string, Sent> | null>(null);
  let tooLarge = $state(false);
  /** The card just added, which takes the caret once its editor exists. */
  let focusOn = $state<string | null>(null);
  /** The control a card's menu hands focus to when it closes, by id; null leaves it to the menu. */
  let focusAfterMenu: string | null = null;
  /** What the last card action did, read out by assistive technology. */
  let announcement = $state("");

  // A reload that is not a save's (a theme change runs invalidateAll, and so does the way back from the public view)
  // merges in the reloaded cards for drafts with no edits. A save's own reload is reconciled once update() returns,
  // below, against the drafts as they are then.
  $effect.pre(() => {
    const cards = data.documents;
    if (data.asPublic) return;
    untrack(() => {
      if (saving === null) documents = draftsAfterReload(cards, $state.snapshot(documents));
    });
  });

  /** What Save sends now, in the order the page shows the cards. */
  const changed = $derived(toSend(documents));
  const dirty = $derived(documents.some(edited));
  // Why the last save was not saved, from the action's answer. Both are written here too: Discard clears them, and an
  // answer that never reached the action sets them, until the next answer does.
  let sessionEnded = $derived(form?.save?.stopped === "session_ended");
  let failure = $derived(sessionEnded ? "" : (form?.error ?? ""));
  const showNotice = $derived(!data.asPublic && (tooLarge || sessionEnded || failure !== "" || dirty));
  /** The cards on the grid, each with its place. */
  const placed = $derived(shown(documents));
  const publicPlaced = $derived(arrange(data.publicDocuments, (document) => document.layout ?? null));

  // Leaving the page loses unsaved words, so it asks first. The public preview is the same page, and its drafts stay.
  // The view toggle names the page by DID while the address may hold the handle, so the route id is what matches.
  beforeNavigate(({ to, cancel, willUnload }) => {
    const samePage = to?.route.id === page.route.id;
    // While a save is out the preview waits: its reload holds no cards, so the save's answer could not give the new
    // cards their rkeys and the next save would create them again.
    if (samePage && saving !== null) {
      cancel();
      return;
    }
    if (!dirty || samePage) return;
    // On an unload the browser asks itself (SvelteKit 3.2.0 beforeNavigate, `willUnload`).
    if (willUnload || !confirm("Leave this page? Your unsaved changes will be lost.")) cancel();
  });

  function discard() {
    for (const draft of documents) {
      draft.text = draft.opened;
      draft.layout = draft.openedLayout;
      draft.surface = draft.openedSurface;
      draft.deleted = false;
    }
    tooLarge = false;
    failure = "";
    sessionEnded = false;
  }

  const save: SubmitFunction = ({ formData, cancel }) => {
    // One save at a time: a second one would send the same new cards again before the first gives them rkeys.
    if (saving !== null) {
      cancel();
      return;
    }
    // The gate refuses a body over the route's limit with a plain-text 413, which enhance cannot read, so a save
    // that large is stopped here and the words stay.
    tooLarge = saveBytes(formData) > MAX_SAVE_BYTES;
    if (tooLarge) {
      cancel();
      return;
    }
    // What this save sends, as the action will read it. The drafts can change while it is out.
    const sent = new Map(changed.map((entry) => [entry.id, entry]));
    saving = sent;
    return async ({ result, update }) => {
      try {
        // An error (the gate's plain-text 429 or 503, a crash, no network) would swap in the error page and lose
        // every draft, so it stays here (SvelteKit 3.2.0 src/runtime/app/forms/client.js, fallback_callback).
        if (result.type === "error") {
          sessionEnded = false;
          failure = "That didn't go through. Try again in a moment. Your words are still here.";
          return;
        }
        await update({ reset: false });
        if (result.type === "success") {
          const deleted = new Set(form?.save?.deleted.map((entry) => entry.rkey));
          documents = draftsAfterSave(data.documents, $state.snapshot(documents), sent, deleted);
        }
      } finally {
        saving = null;
      }
    };
  };

  function addCard() {
    const draft = blank();
    documents.push(draft);
    focusOn = draft.id;
  }

  const moreId = (draft: Draft) => `card-actions-${draft.id}`;
  const undoId = (draft: Draft) => `card-undo-${draft.id}`;
  const MOVED: Record<Move, string> = {
    left: "moved left",
    right: "moved right",
    up: "moved up",
    down: "moved down",
    wider: "made wider",
    narrower: "made narrower",
  };

  function move(draft: Draft, how: Move, name: string) {
    const next = layoutsAfterMove(documents, draft.id, how);
    if (next === null) return;
    for (const each of documents) each.layout = next.get(each.id) ?? each.layout;
    // The card's node moves in the page, which drops focus, so its More button takes it back.
    focusAfterMenu = moreId(draft);
    const place = next.get(draft.id);
    announcement = `${name} ${MOVED[how]}${place ? `: column ${place.x + 1}, row ${place.y + 1}, ${place.w} wide` : ""}. Not saved yet.`;
  }

  function remove(draft: Draft, name: string) {
    if (draft.rkey === "") {
      // A card never saved has nothing to delete: it just goes.
      documents = documents.filter((each) => each.id !== draft.id);
      focusAfterMenu = "add-card";
      announcement = `${name} removed.`;
      return;
    }
    draft.deleted = true;
    focusAfterMenu = undoId(draft);
    announcement = `${name} will be deleted when you save.`;
  }

  async function undo(draft: Draft, name: string) {
    draft.deleted = false;
    announcement = `${name} kept.`;
    await tick();
    document.getElementById(moreId(draft))?.focus();
  }

  function takeFocusAfterMenu(): string | null {
    const next = focusAfterMenu;
    focusAfterMenu = null;
    return next;
  }
</script>

{#if data.profile === null}
  <p>{data.error}</p>
  {#if data.asPublic && page.params.actor !== undefined}
    <p><a href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}>Back to editing</a></p>
  {/if}
{:else}
  <form method="POST" action="?/save" class="mx-6 flex flex-col gap-6" use:enhance={save}>
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      {letter}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      editHref={data.asPublic ? undefined : "/settings/profile"}
      previewing={data.asPublic}
      aside={showNotice}
      ownPage={data.profile.did}
    >
      {#if tooLarge || sessionEnded || failure !== ""}
        <Alert.Root data-tone="danger">
          <Alert.Title>Not saved</Alert.Title>
          <Alert.Description>
            {#if tooLarge}
              That is too large to save at once. Shorten a card, then save again. Your words are still here.
            {:else if sessionEnded}
              That sign-in ended. <a href={resolve("/login")}>Sign in</a> again. Your words are still here.
            {:else}
              {failure}
            {/if}
          </Alert.Description>
          <Alert.Action>
            <Button type="submit" size="xs" disabled={changed.length === 0 || saving !== null}>Save</Button>
            <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
          </Alert.Action>
        </Alert.Root>
      {:else if changed.length > 0}
        <Alert.Root role="status" data-tone="warning">
          <Alert.Title>Unsaved changes</Alert.Title>
          <Alert.Description>This page has changes to save.</Alert.Description>
          <Alert.Action>
            <Button type="submit" size="xs" disabled={saving !== null}>Save</Button>
            <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
          </Alert.Action>
        </Alert.Root>
      {:else if dirty}
        <Alert.Root role="status" data-tone="info">
          <Alert.Title>Nothing to save</Alert.Title>
          <Alert.Description>An empty card isn't saved, and emptying a card doesn't remove it.</Alert.Description>
          <Alert.Action>
            <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
          </Alert.Action>
        </Alert.Root>
      {/if}
    </ProfileHeader>
    {#if data.asPublic}
      {#if data.publicDocuments.length > 0}
        <CardGrid>
          {#each publicPlaced as { item, index, place } (index)}
            <CardCell {place}>
              <Card.Root class="flex-1">
                <Card.Content>
                  <MarkdownDocument content={item.text} />
                </Card.Content>
              </Card.Root>
            </CardCell>
          {/each}
        </CardGrid>
      {:else}
        <p>Nothing on this page is public.</p>
      {/if}
    {:else}
      {#each changed as entry (entry.id)}
        <input type="hidden" name="rkey" value={entry.rkey} />
        <input type="hidden" name="cid" value={entry.cid} />
        <input type="hidden" name="text" value={"text" in entry ? entry.text : ""} />
        <input
          type="hidden"
          name="layout"
          value={"layout" in entry && entry.layout !== undefined ? layoutField(entry.layout) : ""}
        />
        <input type="hidden" name="surface" value={"surface" in entry ? (entry.surface ?? "") : ""} />
        <input type="hidden" name="delete" value={"delete" in entry ? "1" : ""} />
      {/each}
      <p class="sr-only" role="status">{announcement}</p>
      <CardGrid>
        {#each placed as { item: draft, place }, position (draft.id)}
          {@const name = `Card ${position + 1}`}
          <CardCell {place}>
            {#if draft.deleted}
              <!-- Not an alert: the status line below has already said it. -->
              <Alert.Root role="group" aria-label="{name} deleted" data-tone="info" class="flex-1">
                <Alert.Title>{name} deleted</Alert.Title>
                <Alert.Description>It goes when you save. Not saved yet.</Alert.Description>
                <Alert.Action>
                  <Button
                    id={undoId(draft)}
                    type="button"
                    variant="outline"
                    size="xs"
                    onclick={() => undo(draft, name)}
                  >
                    Undo
                  </Button>
                </Alert.Action>
              </Alert.Root>
            {:else}
              <CardMenu
                label={name}
                bind:surface={draft.surface}
                canMove={(how: Move) => layoutsAfterMove(documents, draft.id, how) !== null}
                onmove={(how: Move) => move(draft, how, name)}
                ondelete={() => remove(draft, name)}
                onclosefocus={takeFocusAfterMenu}
                moreId={moreId(draft)}
              >
                <TextCard
                  bind:value={draft.text}
                  surface={draft.surface}
                  label={name}
                  placeholder="Write…"
                  autofocus={draft.id === focusOn}
                />
              </CardMenu>
            {/if}
          </CardCell>
        {/each}
      </CardGrid>
      <Button id="add-card" type="button" variant="outline" class="w-full" onclick={addCard}>
        <Icon name="add" size={16} />
        Add a card
      </Button>
    {/if}
  </form>
{/if}
