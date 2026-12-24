<!-- The member's cards on the board: each cell's keys, menu, handles and body, and the add tile. -->
<script lang="ts">
  import { createAttachmentKey } from "svelte/attachments";
  import { type CardSize, type Surface } from "@unset-sh/card-grid";
  import type { ItemContent } from "#lib/card-board/content.ts";
  import type { Gesture } from "#lib/card-board/drag.ts";
  import { COLUMNS, type Move, type Placed, type Shown } from "#lib/card-board/layout.ts";
  import BoardHandles from "./board-handles.svelte";
  import CardBoard from "../components/cards/card-board.svelte";
  import {
    type CardActions,
    type CardPrivacy,
    cardContribution,
    menuGroups,
    levelName,
    SURFACE_NAMES,
  } from "./card-actions.ts";
  import CardMenu from "./card-menu.svelte";
  import EditorCardBody from "./editor-card-body.svelte";
  import { contentActions } from "./editor-content-actions.ts";
  import { type ItemEditor, pictureFileId } from "#lib/components/cards/item-editor.ts";
  import { cardName } from "#lib/components/cards/registry.ts";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Kbd } from "@unset-sh/ui/components/ui/kbd/index.js";
  import type { EditorTarget } from "#lib/page-editor/target.ts";
  import type { EditorView } from "#lib/page-editor/view.ts";
  import type { AddFlow } from "#lib/page-editor/add-flow.svelte.ts";
  import type { BoardDrag } from "#lib/page-editor/board-drag.svelte.ts";
  import { type BoardKeys, keysOf, reveal } from "#lib/page-editor/board-keys.ts";
  import { setPrivacy } from "#lib/page-editor/card-privacy.ts";
  import { type Draft, draftsAfterMove, rulesOf } from "#lib/page-editor/drafts.ts";
  import type { EditorDialogs } from "#lib/page-editor/editor-dialogs.svelte.ts";
  import { type BoardState, cellId, nameAt } from "#lib/page-editor/board-state.svelte.ts";
  import type { ItemForms } from "#lib/page-editor/item-forms.svelte.ts";
  import type { SaveFlow } from "#lib/page-editor/save-flow.svelte.ts";

  let {
    data,
    target,
    member,
    board,
    drag,
    forms,
    dialogs,
    addFlow,
    flow,
    keys,
  }: {
    data: EditorView["data"];
    target: EditorTarget;
    /** Whom the editor was opened by; all it sends names them. */
    member: string | null;
    board: BoardState;
    drag: BoardDrag;
    forms: ItemForms;
    dialogs: EditorDialogs;
    addFlow: AddFlow;
    flow: SaveFlow;
    keys: BoardKeys;
  } = $props();

  /** The size the member gave the card at `index` of the board, which a narrower screen may show smaller or stretched. */
  const chosenSize = (index: number): CardSize => (board.placed[index] as Placed<Draft>).place;
  const inWords = ({ w, h }: CardSize) => `${w} wide, ${h} tall`;
  function sizeInWords({ index, place }: Shown<Draft>): string {
    const chosen = inWords(chosenSize(index));
    const shown = inWords(place);
    return chosen === shown ? chosen : `${chosen}, shown ${shown} on this screen`;
  }

  /** A card as its menus see it: the cell's right-click menu and its More button show the same rows. */
  function actionsOf({ item: draft, index, columns }: Shown<Draft>): CardActions {
    const name = nameAt(draft, index);
    return {
      rules: rulesOf(draft),
      size: chosenSize(index),
      surface: draft.surface,
      across: columns === COLUMNS,
      canMove: (how: Move) => draftsAfterMove(board.documents, draft.id, how) !== null,
      words: board.words[draft.id] ?? null,
      onmove: (how: Move) => {
        const shownNow = board.move(draft, how);
        if (shownNow === null) return;
        board.setFocusAfterMenu(cellId(draft));
        reveal(draft, shownNow);
      },
      onsize: (size: CardSize) => {
        const shownNow = board.resize(draft, size, name);
        if (shownNow !== null) reveal(draft, shownNow);
      },
      onsurface: (surface: Surface) => {
        draft.surface = surface;
        void board.announce(`${name} style ${SURFACE_NAMES[surface]}. Not saved yet.`);
      },
      ondelete: () => board.setFocusAfterMenu(board.remove(draft)),
      ...(draft.rkey === "" || !target.cardPrivacy
        ? {}
        : {
            privacy: {
              level: draft.visibility ?? null,
              page: data.pageLevel,
              disabled: flow.changed.some((entry) => entry.id === draft.id),
              onprivacy: (level: CardPrivacy | null) =>
                void setPrivacy(member, draft, level, name, board.announce, board.keepPicturesLeft),
            },
          }),
      // Only a text card has words to open as Markdown.
      ...(draft.card.kind === "text"
        ? { onmarkdown: (from: "words" | "file") => dialogs.editMarkdown(draft, from) }
        : {}),
      ...contentActions(draft.content, {
        openForm: (which) => forms.openForm(draft, which, true),
        editCode: () => dialogs.editCode(draft),
        addPicture: () => {
          board.selected = draft.id;
          document.getElementById(pictureFileId({ id: cellId(draft) }))?.click();
        },
        changeContent: (content, change) => board.changeContent(draft, content, change),
        addingPicture: forms.addingTo.has(draft.id),
      }),
      onnote: (message: string) => void board.announce(message),
      cell: cellId(draft),
      closeFocus: board.takeFocusAfterMenu,
    };
  }

  /** The cell's right-click menu, Shift+F10 and the menu key included, as an attachment spread with its attributes. */
  const cellMenu = createAttachmentKey();
</script>

<CardBoard
  placed={board.placed}
  {rulesOf}
  keyOf={(draft: Draft) => draft.id}
  editing
  help="Select a card, then press Alt and up or down to move it earlier or later, Alt and left or right to move it across, Shift and an arrow to resize it, Enter to write in a text card, edit a code card or reach a card's links, buttons, skills, projects, pictures or article title, and Escape to come back, or Delete to delete it. Shift F10 or its actions button opens its menu. Press N to add a card, Control or Command Z to undo, and question mark for every shortcut."
  labelOf={(entry: Shown<Draft>) =>
    `${cardName(entry.item.card.kind)}, ${entry.position + 1} of ${entry.count}, ${sizeInWords(entry)}${board.problemOf(entry.item) === undefined ? "" : ", not saved"}`}
  attributesOf={(entry: Shown<Draft>) => {
    const { item: draft, index, columns } = entry;
    return {
      id: cellId(draft),
      "data-selected": board.selected === draft.id || undefined,
      "data-dragging": drag.dragging === draft.id || undefined,
      "data-new": addFlow.fresh === draft.id || undefined,
      // Brand's rise-in is shown once: the next render of the cell is an ordinary one.
      onanimationend: () => {
        if (addFlow.fresh === draft.id) addFlow.fresh = null;
      },
      "aria-keyshortcuts": keysOf(columns),
      onfocusin: () => (board.selected = draft.id),
      onfocusout: (event: FocusEvent & { currentTarget: HTMLElement }) => {
        keys.deselectOnLeave(event, draft);
        const to = event.relatedTarget;
        if (!(to instanceof Node && event.currentTarget.contains(to))) board.dropIfCleared(draft);
      },
      onclick: () => (board.selected = draft.id),
      // A right-click selects the card before the site's menu opens on it with the card's rows.
      oncontextmenu: () => (board.selected = draft.id),
      [cellMenu]: contextActions((target) => cardContribution(actionsOf(entry), target)),
      onkeydown: (event: KeyboardEvent & { currentTarget: HTMLElement }) =>
        keys.keyOnCell(event, draft, nameAt(draft, index), columns),
    };
  }}
>
  {#snippet cell(entry: Shown<Draft>)}
    {@const { item: draft, index, columns, place } = entry}
    {@const card = draft.card}
    {@const name = nameAt(draft, index)}
    {@const actions = actionsOf(entry)}
    {#if board.selected === draft.id}
      <BoardHandles
        onstart={(kind: Gesture["kind"]) => drag.start(draft, kind)}
        ondrag={(gesture: Gesture) => drag.preview(draft, gesture, columns)}
        onend={(kept: boolean) => void drag.end(draft, kept, name)}
      />
    {/if}
    {#if draft.visibility != null && draft.visibility !== data.pageLevel}
      <!-- A card seen by other people than its page says so on its top edge, where it lies over none of the card's buttons. -->
      <Badge
        variant="secondary"
        class="pointer-events-none absolute start-4 -top-2.5 z-10 pointer-coarse:-top-3.5"
        data-card-audience>{levelName(draft.visibility)}</Badge
      >
    {/if}
    <CardMenu label={name} groups={menuGroups(actions)} cell={actions.cell} afterClose={actions.closeFocus}>
      <EditorCardBody
        {card}
        content={draft.content}
        surface={draft.surface}
        label={name}
        size={place}
        owner={target.owner}
        bind:value={
          () => draft.text,
          (text) => {
            if (text === draft.text) return;
            draft.text = text;
            board.undoable = null;
          }
        }
        bind:actions={() => board.words[draft.id] ?? null, (value) => (board.words[draft.id] = value)}
        editorOf={<C extends ItemContent>(content: C): ItemEditor<C> => forms.itemEditor(draft, content)}
      />
    </CardMenu>
  {/snippet}
  {#snippet add(classes: string)}
    <button
      id="add-card"
      type="button"
      data-board-add
      class={classes}
      aria-haspopup="dialog"
      aria-keyshortcuts="N"
      onclick={() => (addFlow.adding = true)}
    >
      <Icon name="add" size={16} />
      Add a card
      <Kbd aria-hidden="true" class="pointer-coarse:hidden">N</Kbd>
    </button>
  {/snippet}
</CardBoard>
