// The blocks of a text card's words (a paragraph, a heading, a list item, a quote, a code block, a divider) and what
// the pointer, the keyboard and the right-click menu do to one. A press on a block's box, beside or around its words,
// selects the whole block, and ProseMirror drags a selected block; a press on the words puts the caret there. Alt+Up and
// Alt+Down move the block one place. The menu adds an empty line above or below it.
//
// Dragging is ProseMirror's own (prosemirror-view 1.44.0 src/input.ts): a press inside a NodeSelection makes `MouseDown`
// set `mightDrag` and mark the block's element draggable; `dragstart` hands it to `view.dragging` as a move, and `drop`
// deletes it and inserts it where it lands, behind Crepe's drop indicator (crepe 7.23.0 feature/cursor). What this file
// adds is the choice of block, which ProseMirror leaves to a modifier key (Ctrl/Cmd+click, `selectClickedNode`), and a
// move by keyboard, which neither prosemirror-commands 1.7.2 nor Milkdown 7.23.0 has.
import { keymap } from "@milkdown/kit/prose/keymap";
import { Fragment, type Node } from "@milkdown/kit/prose/model";
import { type Command, NodeSelection, Plugin, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { StepMap } from "@milkdown/kit/prose/transform";
import type { EditorView } from "@milkdown/kit/prose/view";

/** Milkdown's list item (preset-commonmark 7.23.0 src/node/list-item.ts), which preset-gfm's task item extends. */
const LIST_ITEM = "list_item";

/**
 * How far outside a line of words, in CSS pixels, a press still counts as on the words: half the gap a line height of
 * 1.5 leaves between two lines of 16px text, so a press between two lines of a paragraph is on its words.
 */
const ON_WORDS = 4;

/**
 * The position before the block that holds `pos`: the list item it is in, so a list's items move one by one, else the
 * block at the top of the words (a quote and its contents are one block). A position between top-level blocks is the
 * block after it; null at the very end.
 */
export function blockAt(doc: Node, pos: number): number | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === LIST_ITEM) return $pos.before(depth);
  }
  if ($pos.depth > 0) return $pos.before(1);
  return $pos.nodeAfter === null ? null : pos;
}

/** The block under the caret, or the block that is selected. */
function selectedBlock({ doc, selection }: EditorState): number | null {
  const inside = selection instanceof NodeSelection && !selection.node.isLeaf ? selection.from + 1 : selection.from;
  return blockAt(doc, inside);
}

/**
 * Moves the selected block, or the one under the caret, one place up (-1) or down (1) among its neighbours: a list item
 * within its list, any other block within the words. The caret or selection moves with it. False at either end.
 */
export const moveBlock =
  (direction: -1 | 1): Command =>
  (state, dispatch) => {
    const at = selectedBlock(state);
    if (at === null) return false;
    const $at = state.doc.resolve(at);
    const block = $at.nodeAfter;
    const index = $at.index() + direction;
    if (block === null || index < 0 || index >= $at.parent.childCount) return false;
    if (dispatch) {
      const neighbour = $at.parent.child(index);
      const from = direction < 0 ? at - neighbour.nodeSize : at;
      const to = from + neighbour.nodeSize + block.nodeSize;
      const movedTo = direction < 0 ? from : at + neighbour.nodeSize;
      const tr = state.tr.replaceWith(
        from,
        to,
        Fragment.fromArray(direction < 0 ? [block, neighbour] : [neighbour, block]),
      );
      const { selection } = state;
      const within = selection.from >= at && selection.to <= at + block.nodeSize;
      tr.setSelection(
        within ? selection.map(tr.doc, StepMap.offset(movedTo - at)) : NodeSelection.create(tr.doc, movedTo),
      );
      dispatch(tr.scrollIntoView());
    }
    return true;
  };

/**
 * Adds an empty line above or below the selected block, or the one under the caret, and puts the caret in it: a
 * paragraph, or in a list a new item of the same list (a task item starts unticked). Crepe's "+" beside a block added a
 * paragraph below it the same way (crepe 7.23.0 src/feature/block-edit/handle/index.ts, `onAdd`).
 */
export const addLine =
  (side: "above" | "below"): Command =>
  (state, dispatch) => {
    const at = selectedBlock(state);
    const block = at === null ? null : state.doc.nodeAt(at);
    if (at === null || block === null) return false;
    const line =
      block.type.name === LIST_ITEM
        ? block.type.createAndFill(
            typeof block.attrs.checked === "boolean" ? { ...block.attrs, checked: false } : block.attrs,
          )
        : state.schema.nodes.paragraph?.create();
    if (line == null) return false;
    if (dispatch) {
      const pos = side === "below" ? at + block.nodeSize : at;
      const tr = state.tr.insert(pos, line);
      dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1))).scrollIntoView());
    }
    return true;
  };

/** Whether the point is on a line of the words drawn in `dom`, give or take ON_WORDS. */
function onWords(dom: globalThis.Node | null, x: number, y: number): boolean {
  if (dom === null) return true;
  const range = document.createRange();
  range.selectNodeContents(dom);
  for (const line of range.getClientRects()) {
    if (
      x >= line.left - ON_WORDS &&
      x <= line.right + ON_WORDS &&
      y >= line.top - ON_WORDS &&
      y <= line.bottom + ON_WORDS
    )
      return true;
  }
  return false;
}

/**
 * The block whose box the pointer pressed, outside its words, or null for a press ProseMirror keeps: on the words, on
 * an empty line (where a press writes), on something inline (a picture), between blocks, or in a table, whose cells are
 * edited in place.
 */
export function pressedBlock(view: EditorView, event: MouseEvent): number | null {
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (hit === null || hit.inside < 0) return null;
  const { doc } = view.state;
  const node = doc.nodeAt(hit.inside);
  if (node === null || node.isInline) return null;
  const $in = doc.resolve(node.isLeaf ? hit.inside : hit.inside + 1);
  for (let depth = $in.depth; depth > 0; depth -= 1) {
    if ($in.node(depth).type.spec.tableRole !== undefined) return null;
  }
  if (node.isTextblock && (node.content.size === 0 || onWords(view.nodeDOM(hit.inside), event.clientX, event.clientY)))
    return null;
  return blockAt(doc, $in.pos);
}

/** A plain press of the main button: a modifier, a double press or another button keeps ProseMirror's meaning. */
const plainPress = (event: MouseEvent) =>
  event.button === 0 && event.detail <= 1 && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;

/**
 * The block plugins for the editor. A plain press on a block's box selects the block before ProseMirror's own
 * `mousedown` runs, so that one press can go on to drag it, and the click that ends the press keeps that selection
 * rather than placing the caret (`handleClick`, which ProseMirror asks before it moves the caret on mouseup).
 */
export const blockPlugins = (): Plugin[] => [
  new Plugin({
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          if (!view.editable || !plainPress(event)) return false;
          const at = pressedBlock(view, event);
          if (at === null) return false;
          // Focus first: selecting while the words are blurred, the focus that ProseMirror's own mousedown then gives
          // them lets the browser's caret replace the selection before a drag can start.
          if (!view.hasFocus()) view.focus();
          const { selection } = view.state;
          if (!(selection instanceof NodeSelection && selection.from === at)) {
            view.dispatch(
              view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)).setMeta("pointer", true),
            );
          }
          return false;
        },
      },
      handleClick: (view, _pos, event) => view.editable && plainPress(event) && pressedBlock(view, event) !== null,
    },
  }),
  keymap({ "Alt-ArrowUp": moveBlock(-1), "Alt-ArrowDown": moveBlock(1) }),
];
