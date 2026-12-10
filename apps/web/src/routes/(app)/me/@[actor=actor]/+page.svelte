<script lang="ts">
  import { tick } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import AddCardDialog from "#lib/components/page-editor/add-card-dialog.svelte";
  import CodeDialog from "#lib/components/cards/code-dialog.svelte";
  import EditorSaveBar from "#lib/components/page-editor/editor-save-bar.svelte";
  import MarkdownDialog from "#lib/components/page-editor/markdown-dialog.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import type { PageProps } from "./$types";
  import { AddFlow } from "#lib/page-editor/add-flow.svelte.ts";
  import { BoardDrag } from "#lib/page-editor/board-drag.svelte.ts";
  import { BoardKeys } from "#lib/page-editor/board-keys.ts";
  import DiscardDialog from "#lib/components/page-editor/discard-dialog.svelte";
  import { draftsAfterDiscard } from "#lib/page-editor/drafts.ts";
  import { BoardState, cellId } from "#lib/page-editor/editor-board.svelte.ts";
  import EditorBoard from "#lib/components/page-editor/editor-board.svelte";
  import { EditorDialogs } from "#lib/page-editor/editor-dialogs.svelte.ts";
  import { ItemForms } from "#lib/page-editor/item-forms.svelte.ts";
  import { cardTextRefusal, MAX_TEXT_GRAPHEMES } from "#lib/page-editor/limits.ts";
  import PublicPreview from "./public-preview.svelte";
  import SaveFields from "#lib/components/page-editor/save-fields.svelte";
  import { SaveFlow, saveKeys } from "#lib/page-editor/save-flow.svelte.ts";

  let { data, form }: PageProps = $props();
  const view = () => ({ data, form });

  const board = new BoardState(() => data.cards);
  const dialogs = new EditorDialogs(board);
  const drag = new BoardDrag(board);
  // Discarding unsaved words asks first; the "Nothing to save" notice has no words to lose and discards at once.
  let confirmingDiscard = $state(false);
  const discardFocus = focusReturn();
  const flow = new SaveFlow(
    view,
    board,
    () => confirmingDiscard || add.adding || dialogs.editingMarkdown || dialogs.editingCode,
  );
  const forms = new ItemForms(board, () => (flow.showNotice ? flow.barHeight + 20 : 0));
  const add = new AddFlow(view, board, drag, forms, dialogs);
  const keys = new BoardKeys(view, board, drag, dialogs);

  /** Puts the page back as it opened: saved cards as they were, and every card not saved yet gone. */
  function discard() {
    const kept = draftsAfterDiscard($state.snapshot(board.documents));
    board.documents = kept.length > 0 ? kept : [board.added([])];
    board.undoable = null;
    forms.openItem = null;
    flow.clearOutcome();
    board.problems = new SvelteMap();
    void landOnBoard();
  }

  /** The Discard button goes with the notice it was in; focus then goes to the first card, not the body. */
  async function landOnBoard() {
    await tick();
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) {
      const first = board.documents[0];
      if (first !== undefined) document.getElementById(cellId(first))?.focus();
    }
  }
</script>

<svelte:head>
  <title>{data.name === "" ? "Your page" : data.asPublic ? `${data.name}, public view` : data.name} · unset</title>
</svelte:head>

{#if data.profile === null}
  <p>{data.error}</p>
  {#if data.asPublic && page.params.actor !== undefined}
    <p><a href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}>Back to editing</a></p>
  {/if}
{:else}
  <!-- Whose page this is: a card draws only this member's own library images (library-image.ts). -->
  {@const owner = data.profile.did}
  <form method="POST" action="?/save" class="flex flex-col gap-4" bind:this={flow.saveForm} use:enhance={flow.save}>
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      avatar={data.profile.avatar}
      editHref={data.asPublic ? undefined : "/settings/profile"}
      editing={!data.asPublic}
      ownPage
      origin={page.url.origin}
      shared={data.pageLevel === "public"}
      viewingAs={data.previewAs ?? undefined}
    />
    {#if data.asPublic}
      <PublicPreview {data} {owner} />
    {:else}
      <SaveFields changed={flow.changed} />
      <p class="sr-only" role="status">{board.announcement}</p>
      <p class="sr-only" role="status">{flow.noticeText}</p>
      <EditorBoard {data} {owner} {board} {drag} {forms} {dialogs} addFlow={add} {flow} {keys} />
    {/if}
    {#if flow.showNotice}
      <EditorSaveBar
        status={{
          tooLarge: flow.tooLarge,
          sessionEnded: flow.sessionEnded,
          signInAgain: flow.signInAgain,
          saveIncomplete: flow.saveIncomplete,
          canUndo: board.canUndo,
          unsaved: flow.unsaved,
          dirty: flow.dirty,
          saved: flow.saved,
          saveDisabled: flow.saveDisabled,
          failure: flow.failure,
          undoTitle: board.undoable?.what ?? null,
          unwritten: board.unwritten,
        }}
        bind:barHeight={flow.barHeight}
        {saveKeys}
        undo={board.undo}
        {discard}
        confirmDiscard={() => (discardFocus.from(), (confirmingDiscard = true))}
      >
        {#snippet loginLink()}
          <a href={resolve("/login")}>Sign in</a>
        {/snippet}
        {#snippet publicLink()}
          <a href={resolve("/(app)/@[actor=actor]", { actor: owner })}>{page.url.host}/@{page.params.actor}</a>
        {/snippet}
      </EditorSaveBar>
    {/if}
  </form>
{/if}

<svelte:document onpointerdown={keys.deselectOutside} />
<svelte:window
  onfocusin={flow.revealFocus}
  onclickcapture={keys.inertLink}
  onauxclickcapture={keys.inertLink}
  ondragstartcapture={keys.inertLink}
  onkeydown={(event) => {
    flow.saveShortcut(event);
    add.shortcut(event);
    keys.deleteShortcut(event);
    keys.undoShortcut(event);
  }}
/>

<AddCardDialog bind:open={add.adding} onadd={add.addCard} onCloseAutoFocus={add.focusAdded} />

<MarkdownDialog
  bind:this={dialogs.markdownDialog}
  bind:open={dialogs.editingMarkdown}
  refusal={cardTextRefusal}
  maxCharacters={MAX_TEXT_GRAPHEMES}
  onapply={dialogs.applyMarkdown}
  onclose={dialogs.closeMarkdown}
/>

<CodeDialog
  bind:this={dialogs.codeDialog}
  bind:open={dialogs.editingCode}
  onapply={dialogs.applyCode}
  onclose={dialogs.closeCode}
/>

<DiscardDialog
  bind:open={confirmingDiscard}
  ondiscard={discard}
  onCloseAutoFocus={(event: Event) => {
    discardFocus.restore(event);
    void landOnBoard();
  }}
/>
