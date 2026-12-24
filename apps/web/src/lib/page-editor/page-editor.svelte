<!--
  The card page editor the member's page and a community's tabs share: the board, its dialogs and the save bar, in one
  form that posts to the target's save action. The page draws its header, and its audience preview when it has one.
-->
<script lang="ts">
  import { isVisibility } from "@unset-sh/authz/visibility";
  import { naming } from "#lib/shell/opened-for.ts";
  import { tick, type Snippet, untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { focusReturn } from "#lib/components/confirm/focus-return.ts";
  import { AddFlow } from "#lib/page-editor/add-flow.svelte.ts";
  import { BoardDrag } from "#lib/page-editor/board-drag.svelte.ts";
  import { BoardKeys } from "#lib/page-editor/board-keys.ts";
  import { draftsAfterDiscard } from "#lib/page-editor/drafts.ts";
  import { BoardState, cellId } from "#lib/page-editor/board-state.svelte.ts";
  import { EditorDialogs } from "#lib/page-editor/editor-dialogs.svelte.ts";
  import { setLibraries } from "#lib/image-library/libraries.ts";
  import { ItemForms } from "#lib/page-editor/item-forms.svelte.ts";
  import { cardTextRefusal, MAX_TEXT_GRAPHEMES } from "#lib/page-editor/limits.ts";
  import { Press } from "#lib/page-editor/press.ts";
  import { SaveFlow, saveKeys } from "#lib/page-editor/save-flow.svelte.ts";
  import type { EditorTarget } from "#lib/page-editor/target.ts";
  import type { EditorView } from "#lib/page-editor/view.ts";
  import CodeDialog from "../components/cards/code-dialog.svelte";
  import AddCardDialog from "./add-card-dialog.svelte";
  import DiscardDialog from "./discard-dialog.svelte";
  import type { Draft } from "./drafts.ts";
  import EditorBoard from "./editor-board.svelte";
  import EditorSaveBar from "./editor-save-bar.svelte";
  import MarkdownDialog from "./markdown-dialog.svelte";
  import SaveFields from "./save-fields.svelte";
  import UnfinishedNotice from "./unfinished-notice.svelte";

  let {
    data,
    form,
    target,
    header,
    preview,
    publicLink,
  }: EditorView & {
    target: EditorTarget;
    /** The page's header, drawn inside the editor's form. */
    header: Snippet;
    /** The page as an audience sees it, drawn in place of the board while `data.asPublic`. */
    preview?: Snippet;
    /** The link the save bar gives to the page as others see it. */
    publicLink: Snippet;
  } = $props();
  const view = () => ({ data, form });
  // Once: the root layout, or the page, may be read again for another member while the words here stay.
  const member = untrack(() => target.member);
  setLibraries(() => target.libraries);

  const press = new Press();
  const board = new BoardState(
    () => data.cards,
    () => (isVisibility(data.pageLevel) ? data.pageLevel : null),
    press,
  );
  const dialogs = new EditorDialogs(board);
  const drag = new BoardDrag(board);
  const left = $derived(board.picturesLeft(data));
  /** From the notice, whose button goes with it: the next card takes the focus. */
  async function deleteAgain(draft: Draft) {
    const next = board.remove(draft);
    await tick();
    document.getElementById(next)?.focus();
  }
  // Discarding unsaved words asks first; the "Nothing to save" notice has no words to lose and discards at once.
  let confirmingDiscard = $state(false);
  const discardFocus = focusReturn();
  const flow: SaveFlow = new SaveFlow(
    view,
    board,
    () => confirmingDiscard || add.adding || dialogs.editingMarkdown || dialogs.editingCode,
    (from, to) => target.keepsEditor(from, to),
    press,
  );
  const forms = new ItemForms(board, () => (flow.barShown ? flow.barHeight : 0), member);
  const add = new AddFlow(view, board, drag, forms, dialogs);
  const keys = new BoardKeys(view, board, drag, dialogs);

  /** Puts the page back as it opened: saved cards as they were, and every card not saved yet gone. */
  function discard() {
    const kept = draftsAfterDiscard($state.snapshot(board.documents), data.cards);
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

<form
  method="POST"
  autocomplete="off"
  action={naming(target.action, member)}
  class="flex flex-col gap-4"
  bind:this={flow.saveForm}
  use:enhance={flow.save}
>
  {@render header()}
  {#if data.asPublic && target.viewAs}
    {@render preview?.()}
  {:else}
    <SaveFields
      changed={flow.changed}
      audienceOf={target.cardPrivacy ? flow.audienceOf : undefined}
      firstPage={data.noPage === true}
    />
    <p class="sr-only" role="status">{board.announcement}</p>
    <p class="sr-only" role="status">{flow.noticeText}</p>
    {#if target.cardPrivacy}
      <UnfinishedNotice
        drafts={board.documents}
        versions={data.versions ?? []}
        picturesPublic={left.picturesPublic === true}
        picturesStay={left.picturesStay}
        picturesRetried={left.picturesRetried === true}
        owner={target.owner}
        {member}
        announce={board.announce}
        onleft={board.keepPicturesLeft}
        ondelete={deleteAgain}
      />
    {/if}
    <EditorBoard {data} {target} {member} {board} {drag} {forms} {dialogs} addFlow={add} {flow} {keys} />
  {/if}
  {#if flow.barShown}
    <EditorSaveBar
      status={{
        tooLarge: flow.tooLarge,
        sessionEnded: flow.sessionEnded,
        reconnect: flow.reconnect,
        signInAgain: flow.signInAgain,
        saveIncomplete: flow.offersRetry,
        undeleted: flow.undeleted,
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
      {publicLink}
    >
      {#snippet loginLink()}
        <a href={resolve("/login")}>Sign in</a>
      {/snippet}
    </EditorSaveBar>
  {/if}
</form>

<svelte:document onpointerdown={keys.deselectOutside} />
<svelte:window
  onpointerdowncapture={press.start}
  onmousedowncapture={press.start}
  onpointerupcapture={press.lift}
  onmouseupcapture={press.end}
  onpointercancelcapture={press.end}
  onfocusin={flow.revealFocus}
  onclickcapture={keys.inertLink}
  onauxclickcapture={keys.inertLink}
  ondragstartcapture={keys.inertLink}
  onkeydown={(event: KeyboardEvent) => {
    flow.saveShortcut(event);
    add.shortcut(event);
    keys.deleteShortcut(event);
    keys.undoShortcut(event);
  }}
/>

<AddCardDialog bind:open={add.adding} kinds={target.kinds} onadd={add.addCard} onCloseAutoFocus={add.focusAdded} />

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
  onCloseAutoFocus={(event) => {
    discardFocus.restore(event);
    void landOnBoard();
  }}
/>
