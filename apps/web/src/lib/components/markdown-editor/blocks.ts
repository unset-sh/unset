// The blocks of a text card's words (paragraph, heading, list item, quote, code block, divider) and what the pointer,
// keyboard and right-click menu do to one. A press on a block's box selects the whole block and ProseMirror drags it;
// a press on the words puts the caret there. Alt+Up and Alt+Down move the block; the menu adds an empty line above or below.
import { keymap } from "@milkdown/kit/prose/keymap";
import { Fragment, type Node } from "@milkdown/kit/prose/model";
import { type Command, NodeSelection, Plugin, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { StepMap } from "@milkdown/kit/prose/transform";
import type { EditorView } from "@milkdown/kit/prose/view";

/** Milkdown's list item, which preset-gfm's task item extends. */
const LIST_ITEM = "list_item";

/** How far outside a line of words, in CSS pixels, a press still counts as on the words: half the gap a 1.5 line height leaves between 16px lines. */
const ON_WORDS = 4;

/** The position before the block that holds `pos`: its list item, else the top-level block (a quote and its contents are one). Null at the very end. */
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

/** Moves the selected block, or the one under the caret, one place up (-1) or down (1): a list item within its list, any other block within the words. False at either end. */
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

/** Adds an empty line above or below the selected block, or the one under the caret, and puts the caret in it: a paragraph, or a new item of the same list. */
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

/** The block whose box the pointer pressed outside its words, or null for a press ProseMirror keeps: on the words, an empty line, something inline, between blocks or in a table. */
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

/** The block plugins. A plain press on a block's box selects it before ProseMirror's `mousedown`, so the same press can drag it, and the click keeps the selection. */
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
