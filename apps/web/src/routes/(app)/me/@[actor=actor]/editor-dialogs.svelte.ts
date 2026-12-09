// The Markdown and code dialogs a card opens, and which card each one is for.
import type { CodeContent } from "#lib/card-board/content.ts";
import type CodeDialog from "#lib/components/profile/cards/code-dialog.svelte";
import type MarkdownDialog from "#lib/components/profile/markdown-dialog.svelte";
import { type BoardState, cellId } from "./editor-board.svelte.ts";
import type { Draft } from "./drafts.ts";

export class EditorDialogs {
  /** "Edit as Markdown" is open, and the id of the card it is for, which Apply rewrites. */
  editingMarkdown = $state(false);
  markdownDialog = $state<ReturnType<typeof MarkdownDialog>>();
  /** A code card's form is open, and the id of the card it is for, which Done rewrites. */
  editingCode = $state(false);
  codeDialog = $state<ReturnType<typeof CodeDialog>>();

  #markdownFor: string | null = null;
  #codeFor: string | null = null;
  #board: BoardState;

  constructor(board: BoardState) {
    this.#board = board;
  }

  editMarkdown = (draft: Draft, from: "words" | "file") => {
    this.#markdownFor = draft.id;
    this.markdownDialog?.show(draft.text, from);
  };

  /** The card the dialog is for, looked up when needed: a reload while it was open may have replaced the drafts. */
  #markdownDraft = () => this.#board.documents.find((each) => each.id === this.#markdownFor);

  applyMarkdown = (text: string) => {
    const draft = this.#markdownDraft();
    if (draft === undefined) return;
    draft.text = text;
    void this.#board.announce("Text updated from Markdown. Not saved yet.");
  };

  /** Apply gives focus to the card, which now holds the new words; Cancel gives it back to the words. */
  closeMarkdown = (applied: boolean) => {
    const draft = this.#markdownDraft();
    this.#markdownFor = null;
    if (draft === undefined) return;
    if (applied) document.getElementById(cellId(draft))?.focus();
    else this.#board.words[draft.id]?.focus();
  };

  /** Opens the code card's form on what it holds now, with why the last save refused it while it holds that. */
  editCode = (draft: Draft) => {
    if (draft.content?.kind !== "code") return;
    const problem = this.#board.problemOf(draft);
    this.#codeFor = draft.id;
    this.#board.selected = draft.id;
    this.codeDialog?.show(
      draft.content,
      problem === undefined ? undefined : { key: problem.field, reason: problem.reason },
    );
  };

  /** The card the code form is for, looked up when needed: a reload while it was open may have replaced the drafts. */
  #codeDraft = () => this.#board.documents.find((each) => each.id === this.#codeFor);

  applyCode = (content: CodeContent) => {
    const draft = this.#codeDraft();
    if (draft !== undefined) this.#board.changeContent(draft, content, { message: "Code changed" });
  };

  /** The card takes focus back once its form closes, whether or not it changed. */
  closeCode = () => {
    const draft = this.#codeDraft();
    this.#codeFor = null;
    if (draft !== undefined) document.getElementById(cellId(draft))?.focus();
  };
}
