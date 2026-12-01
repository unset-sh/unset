<script lang="ts">
  import { tick, untrack } from "svelte";
  import { enhance } from "$app/forms";
  import { beforeNavigate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { CARD_TYPES } from "#lib/card-board/card-types.ts";
  import { arrange, layoutField, type Move, type Shown } from "#lib/card-board/layout.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import CardMenu from "#lib/components/profile/card-menu.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/ui/markdown-body/markdown-document.svelte";
  import type { WordsActions } from "#lib/components/ui/markdown-body/index.ts";
  import { TextCard } from "#lib/components/ui/text-card/index.ts";
  import type { PageProps, SubmitFunction } from "./$types";
  import {
    addedDraft,
    type Draft,
    type SavedCard,
    type Sent,
    draftsAfterReload,
    draftsAfterSave,
    draftsAfterMove,
    edited,
    openedDrafts,
    saveBytes,
    shown,
    toSend,
  } from "./drafts.ts";
  import { MAX_SAVE_BYTES } from "./limits.ts";
  import { type Problem, problemsOf } from "./refusals.ts";

  let { data, form }: PageProps = $props();

  const letter = $derived.by(() => {
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(data.name);
    const [first] = segments;
    return (first?.segment ?? "?").toLocaleUpperCase("en");
  });

  /** Plain counter for the ids of cards not saved yet; never read by the template. */
  let nextDraft = 0;
  const added = (drafts: readonly Draft[]): Draft => addedDraft(drafts, `draft-${nextDraft++}`);
  const opened = (cards: readonly SavedCard[]): Draft[] => (cards.length > 0 ? openedDrafts(cards) : [added([])]);

  /** The cards as the member edits them. They outlive a reload of the page's data, which never drops typed words. */
  let documents = $state<Draft[]>(untrack(() => opened(data.documents)));
  /** What the save that is out sent for each card, by draft id; null when no save is out. */
  let saving = $state.raw<ReadonlyMap<string, Sent> | null>(null);
  let tooLarge = $state(false);
  /** The cards the last save left unwritten and why, by draft id. A card shows its own while its words are the ones sent. */
  let problems = $state.raw<ReadonlyMap<string, Problem>>(new Map());
  const problemOf = (draft: Draft): Problem | undefined => {
    const found = problems.get(draft.id);
    return found !== undefined && found.text === draft.text ? found : undefined;
  };
  /** A card's name, by its place in the page's reading order. */
  const nameAt = (index: number) => `Card ${index + 1}`;
  /** The cards on the grid, in reading order, which a move keeps the same as the order they show in. */
  const placed = $derived(shown(documents));
  /** What the save bar says of each card the last save left unwritten: its name and why. */
  const unwritten = $derived(
    placed.flatMap(({ item, index }) => {
      const problem = item.deleted ? undefined : problemOf(item);
      return problem === undefined ? [] : [`${nameAt(index)} couldn't be saved: ${problem.reason}`];
    }),
  );
  /** What each card's editor offers its right-click menu, by draft id; an entry is null until that editor exists. */
  let words = $state<Record<string, WordsActions | null | undefined>>({});
  /** The card just added, which takes the caret once its editor exists. */
  let focusOn = $state<string | null>(null);
  /** The control a card's menu hands focus to when it closes, by id; null leaves it to the menu. */
  let focusAfterMenu: string | null = null;
  /** What the last card action did, read out by assistive technology. */
  let announcement = $state("");
  /** The last save went through. */
  let justSaved = $state(false);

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
  const changed = $derived(toSend(documents, data.documents));
  const dirty = $derived(documents.some(edited));
  /** Something the member did is waiting to be saved; a page read out of display order alone is not that. */
  const unsaved = $derived(dirty && changed.length > 0);
  // Why the last save was not saved, from the action's answer. Both are written here too: Discard clears them, and an
  // answer that never reached the action sets them, until the next answer does.
  let sessionEnded = $derived(form?.save?.stopped === "session_ended");
  let failure = $derived(sessionEnded ? "" : (form?.error ?? ""));
  const saved = $derived(justSaved && !dirty);
  const showNotice = $derived(!data.asPublic && (tooLarge || sessionEnded || failure !== "" || dirty || saved));
  /** What the notice says now. The region below is always on the page, so a change of its text is read out. */
  const noticeText = $derived(
    tooLarge || sessionEnded || failure !== ""
      ? "" // The "Not saved" alert is role="alert" and says it itself.
      : unsaved
        ? unwritten.length > 0
          ? `${unwritten.join(". ")}.`
          : "Unsaved changes."
        : dirty
          ? "Nothing to save."
          : saved
            ? "Saved."
            : "",
  );
  // Every card on a page is a text card so far.
  const textRules = () => CARD_TYPES.text;
  const publicPlaced = $derived(arrange(data.publicDocuments, (document) => document.layout ?? null, textRules));

  /** Says `message`, again when it repeats the last one: a live region reads a change, and the same text is none. */
  async function announce(message: string) {
    announcement = "";
    await tick();
    announcement = message;
  }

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

  // Discarding unsaved words asks first; the "Nothing to save" notice has no words to lose and discards at once.
  let confirmingDiscard = $state(false);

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
    problems = new Map();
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
    justSaved = false;
    problems = new Map();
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
          problems = form?.save ? problemsOf(form.save, sent) : new Map();
          justSaved = problems.size === 0;
        }
      } finally {
        saving = null;
        // The Save button that had focus goes with its notice, which would leave focus on the body; the notice that
        // answers takes it then. A member who went on typing keeps the caret.
        await tick();
        const active = document.activeElement;
        if (active === null || active === document.body || !active.isConnected) {
          document.getElementById("save-notice")?.focus();
        }
      }
    };
  };

  function addCard() {
    const draft = added(documents);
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
    const next = draftsAfterMove(documents, draft.id, how);
    if (next === null) return;
    documents = next;
    // The card's node moves in the page, which drops focus, so its More button takes it back.
    focusAfterMenu = moreId(draft);
    // The cards are numbered in the order they show, so a move can rename the card.
    const at = shown(next).findIndex((each) => each.item.id === draft.id);
    const place = next.find((each) => each.id === draft.id)?.layout;
    const where = place ? `: column ${place.x + 1}, row ${place.y + 1}, ${place.w} wide` : "";
    void announce(`${name} ${MOVED[how]}, now card ${at + 1}${where}. Not saved yet.`);
  }

  function remove(draft: Draft, name: string) {
    if (draft.rkey === "") {
      // A card never saved has nothing to delete: it just goes.
      documents = documents.filter((each) => each.id !== draft.id);
      focusAfterMenu = "add-card";
      void announce(`${name} removed.`);
      return;
    }
    draft.deleted = true;
    focusAfterMenu = undoId(draft);
    void announce(`${name} will be deleted when you save.`);
  }

  async function undo(draft: Draft, name: string) {
    draft.deleted = false;
    void announce(`${name} kept.`);
    await tick();
    document.getElementById(moreId(draft))?.focus();
  }

  function takeFocusAfterMenu(): string | null {
    const next = focusAfterMenu;
    focusAfterMenu = null;
    return next;
  }
</script>

<svelte:head>
  <title>{data.name === "" ? "Your page" : data.asPublic ? `${data.name}, public view` : data.name} · Unset</title>
</svelte:head>

{#if data.profile === null}
  <p>{data.error}</p>
  {#if data.asPublic && page.params.actor !== undefined}
    <p><a href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}>Back to editing</a></p>
  {/if}
{:else}
  <form method="POST" action="?/save" class="flex flex-col gap-6" use:enhance={save}>
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      {letter}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      editHref={data.asPublic ? undefined : "/settings/profile"}
      previewing={data.asPublic}
      ownPage={data.profile.did}
    />
    {#if data.asPublic}
      {#if data.publicDocuments.length > 0}
        <CardBoard placed={publicPlaced} rulesOf={textRules} keyOf={(_: unknown, index: number) => index}>
          {#snippet cell({ item, position, count }: Shown<PageProps["data"]["publicDocuments"][number]>)}
            <Card.Root>
              <!-- A card's words scroll inside its cell, so the region takes focus to scroll from the keyboard. -->
              <Card.Content
                data-board-scroll
                tabindex={0}
                role="region"
                aria-label="Text card, {position + 1} of {count}"
              >
                <MarkdownDocument content={item.text} />
              </Card.Content>
            </Card.Root>
          {/snippet}
        </CardBoard>
      {:else}
        <p>Nothing on this page is public.</p>
      {/if}
    {:else}
      {#each changed as entry (entry.id)}
        <input type="hidden" name="op" value={"delete" in entry ? "delete" : "place" in entry ? "place" : "edit"} />
        <input type="hidden" name="rkey" value={entry.rkey} />
        <input type="hidden" name="cid" value={entry.cid} />
        <input type="hidden" name="text" value={"text" in entry ? entry.text : ""} />
        <input type="hidden" name="layout" value={"layout" in entry && entry.layout ? layoutField(entry.layout) : ""} />
        <input type="hidden" name="surface" value={"surface" in entry ? (entry.surface ?? "") : ""} />
      {/each}
      <p class="sr-only" role="status">{announcement}</p>
      <p class="sr-only" role="status">{noticeText}</p>
      <CardBoard
        {placed}
        rulesOf={textRules}
        keyOf={(draft: Draft) => draft.id}
        editing
        help="Tab to a card, then to its actions button to move it, change its style or delete it."
        labelOf={({ item, position, count, place }: Shown<Draft>) =>
          `Text card, ${position + 1} of ${count}, ${place.w} wide, ${place.h} tall${problemOf(item) === undefined ? "" : ", not saved"}`}
      >
        {#snippet cell({ item: draft, index, columns }: Shown<Draft>)}
          {@const name = nameAt(index)}
          {#if draft.deleted}
            <!-- Not an alert: the status line below has already said it. -->
            <Alert.Root role="group" aria-label="{name} deleted" data-tone="info" class="flex-1">
              <Alert.Title>{name} deleted</Alert.Title>
              <Alert.Description>It goes when you save. Not saved yet.</Alert.Description>
              <Alert.Action>
                <Button id={undoId(draft)} type="button" variant="outline" size="xs" onclick={() => undo(draft, name)}>
                  Undo
                </Button>
              </Alert.Action>
            </Alert.Root>
          {:else}
            <CardMenu
              label={name}
              bind:surface={draft.surface}
              across={columns === 5}
              canMove={(how: Move) => draftsAfterMove(documents, draft.id, how) !== null}
              onmove={(how: Move) => move(draft, how, name)}
              onsurface={(style: string) => void announce(`${name} style ${style}. Not saved yet.`)}
              ondelete={() => remove(draft, name)}
              onclosefocus={takeFocusAfterMenu}
              onnote={(message: string) => void announce(message)}
              moreId={moreId(draft)}
              words={words[draft.id] ?? null}
            >
              <TextCard
                bind:value={draft.text}
                bind:actions={words[draft.id]}
                surface={draft.surface}
                label={name}
                placeholder="Write…"
                autofocus={draft.id === focusOn}
              />
            </CardMenu>
          {/if}
        {/snippet}
        {#snippet add(classes: string)}
          <button id="add-card" type="button" data-board-add class={classes} onclick={addCard}>
            <Icon name="add" size={16} />
            Add a card
          </button>
        {/snippet}
      </CardBoard>
    {/if}
    {#if showNotice}
      <!-- A bar that stays at the bottom of the window, so it is in view wherever the member is on the page. -->
      <div class="sticky bottom-4 z-10 -mx-2 shadow-md">
        {#if tooLarge || sessionEnded || failure !== ""}
          <Alert.Root id="save-notice" tabindex={-1} data-tone="danger">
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
              <Button type="button" variant="outline" size="xs" onclick={() => (confirmingDiscard = true)}
                >Discard</Button
              >
            </Alert.Action>
          </Alert.Root>
        {:else if unsaved}
          <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="warning">
            <Alert.Title>Unsaved changes</Alert.Title>
            <Alert.Description>
              {#if unwritten.length > 0}
                <ul>
                  {#each unwritten as line (line)}<li>{line}</li>{/each}
                </ul>
                Your words are still here.
              {:else}
                This page has changes to save.
              {/if}
            </Alert.Description>
            <Alert.Action>
              <Button type="submit" size="xs" disabled={saving !== null}>Save</Button>
              <Button type="button" variant="outline" size="xs" onclick={() => (confirmingDiscard = true)}
                >Discard</Button
              >
            </Alert.Action>
          </Alert.Root>
        {:else if dirty}
          <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="info">
            <Alert.Title>Nothing to save</Alert.Title>
            <Alert.Description>An empty card isn't saved, and emptying a card doesn't remove it.</Alert.Description>
            <Alert.Action>
              <Button type="button" variant="outline" size="xs" onclick={discard}>Discard</Button>
            </Alert.Action>
          </Alert.Root>
        {:else if saved}
          <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="success">
            <Alert.Title>Saved</Alert.Title>
            <Alert.Description>Your page is up to date.</Alert.Description>
          </Alert.Root>
        {/if}
      </div>
    {/if}
  </form>
{/if}

<AlertDialog.Root bind:open={confirmingDiscard}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Discard your changes?</AlertDialog.Title>
      <AlertDialog.Description>Your page goes back to how it was when you opened it.</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep editing</AlertDialog.Cancel>
      <AlertDialog.Action variant="destructive" onclick={discard}>Discard</AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
