// What the editor offers the card's right-click menu: the actions of the words under the pointer. The menu is the card
// menu's (profile/card-menu.svelte); this file is only what the editor can do, so the menu never reaches into Milkdown.
import type { Crepe } from "@milkdown/crepe";
import type { editorViewCtx as EditorViewCtx } from "@milkdown/kit/core";
import type { selectAll as SelectAll } from "@milkdown/kit/prose/commands";
import type * as Commonmark from "@milkdown/kit/preset/commonmark";
import type { callCommand as CallCommand } from "@milkdown/kit/utils";

export type BlockKind =
  "text" | "heading-1" | "heading-2" | "heading-3" | "bullet-list" | "ordered-list" | "quote" | "code" | "divider";

/** The block types the menu lists, in order, with their labels. */
export const BLOCKS: readonly { kind: BlockKind; label: string }[] = [
  { kind: "text", label: "Text" },
  { kind: "heading-1", label: "Heading 1" },
  { kind: "heading-2", label: "Heading 2" },
  { kind: "heading-3", label: "Heading 3" },
  { kind: "bullet-list", label: "Bulleted list" },
  { kind: "ordered-list", label: "Numbered list" },
  { kind: "quote", label: "Quote" },
  { kind: "code", label: "Code block" },
  { kind: "divider", label: "Divider" },
];

export type WordsActions = {
  /** Whether any words are selected, read when the menu opens. */
  hasSelection(): boolean;
  /** Turns the block under the caret into `kind`, or adds a divider after it. */
  block(kind: BlockKind): void;
  /** Each returns false when the browser refused the clipboard (no permission, or no secure page). */
  cut(): Promise<boolean>;
  copy(): Promise<boolean>;
  paste(): Promise<boolean>;
  selectAll(): void;
  /** Puts the caret back in the words, as a closed menu leaves it. */
  focus(): void;
};

/** The Milkdown pieces the editor loads for its own use, which the actions run on. */
export type Kit = {
  editorViewCtx: typeof EditorViewCtx;
  callCommand: typeof CallCommand;
  commonmark: typeof Commonmark;
  selectAll: typeof SelectAll;
};

/**
 * Whether a context-menu event inside the words opens our menu. Shift keeps the browser's own menu (spelling
 * suggestions, which a page cannot offer; Firefox does not even send the event then), and a touch long-press keeps the
 * browser's selection handles. The Menu key and Shift+F10 arrive as an event with no button and no Shift (measured in Playwright's
 * Chromium: button -1, shiftKey false), so the keyboard opens our menu.
 */
export function opensWordsMenu(event: { shiftKey: boolean; pointerType?: string }): boolean {
  return !event.shiftKey && event.pointerType !== "touch";
}

export function createWordsActions(crepe: Crepe, kit: Kit): WordsActions {
  const { editorViewCtx, callCommand, commonmark } = kit;
  const view = () => crepe.editor.action((ctx) => ctx.get(editorViewCtx));
  const run = (command: Parameters<typeof callCommand>[0], payload?: unknown) =>
    crepe.editor.action(callCommand(command, payload as never));

  async function copy(): Promise<boolean> {
    const editor = view();
    const { selection } = editor.state;
    if (selection.empty) return false;
    // The same serialising a copy key press runs (prosemirror-view 1.44.0 `serializeForClipboard`), so a paste
    // elsewhere in the editor behaves as a paste of copied words.
    const { dom, text } = editor.serializeForClipboard(selection.content());
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([dom.innerHTML], { type: "text/html" }),
        }),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  return {
    hasSelection: () => !view().state.selection.empty,
    block(kind) {
      switch (kind) {
        case "text":
          return void run(commonmark.turnIntoTextCommand.key);
        case "heading-1":
          return void run(commonmark.wrapInHeadingCommand.key, 1);
        case "heading-2":
          return void run(commonmark.wrapInHeadingCommand.key, 2);
        case "heading-3":
          return void run(commonmark.wrapInHeadingCommand.key, 3);
        case "bullet-list":
          return void run(commonmark.wrapInBulletListCommand.key);
        case "ordered-list":
          return void run(commonmark.wrapInOrderedListCommand.key);
        case "quote":
          return void run(commonmark.wrapInBlockquoteCommand.key);
        case "code":
          return void run(commonmark.createCodeBlockCommand.key);
        case "divider":
          return void run(commonmark.insertHrCommand.key);
      }
    },
    copy,
    async cut() {
      if (!(await copy())) return false;
      const editor = view();
      editor.dispatch(editor.state.tr.deleteSelection().scrollIntoView());
      return true;
    },
    async paste() {
      try {
        const editor = view();
        for (const item of await navigator.clipboard.read()) {
          // As a paste key press chooses: the HTML when the clipboard has it, else the text.
          if (item.types.includes("text/html")) {
            return editor.pasteHTML(await (await item.getType("text/html")).text());
          }
          if (item.types.includes("text/plain")) {
            return editor.pasteText(await (await item.getType("text/plain")).text());
          }
        }
        return false;
      } catch {
        return false;
      }
    },
    selectAll() {
      const editor = view();
      kit.selectAll(editor.state, editor.dispatch);
    },
    focus: () => view().focus(),
  };
}
