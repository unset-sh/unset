// Saving the page: what Save sends, the notice and save bar's state, the save's answer, and leaving with unsaved words.
import { tick, untrack } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { browser } from "$app/env";
import { beforeNavigate } from "$app/navigation";
import { page } from "$app/state";
import { offerSave, signOut } from "#lib/shell/unsaved.ts";
import type { PageProps, SubmitFunction } from "./$types";
import type { BoardState } from "./editor-board.svelte.ts";
import { draftsAfterReload, draftsAfterSave, edited, type Sent, saveBytes, toSend } from "./drafts.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";
import { problemsOf } from "./refusals.ts";

/**
 * The browser's platform: the User-Agent Client Hints brand where the browser has one ("macOS"), else
 * navigator.platform ("MacIntel", "iPhone"), which MDN gives for choosing between ⌘ and Ctrl in a shortcut's label.
 */
const platform = browser
  ? ((navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform)
  : "";

/** The save shortcut as the Save button shows it; aria-keyshortcuts names both to assistive technology. */
export const saveKeys = /^(mac|iphone|ipad)/i.test(platform) ? "⌘ S" : "Ctrl S";

export class SaveFlow {
  /** What the save that is out sent for each card, by draft id; null when no save is out. */
  saving = $state.raw<ReadonlyMap<string, Sent> | null>(null);
  tooLarge = $state(false);
  /** The last save went through. */
  justSaved = $state(false);
  /** The save bar's own form, which Ctrl+S (Command+S on a Mac) submits from anywhere on the page. */
  saveForm = $state<HTMLFormElement>();
  /** The floating save bar's height, while it shows. */
  barHeight = $state(0);

  #view: () => Pick<PageProps, "data" | "form">;
  #board: BoardState;
  /** Whether a dialog is open: its question owns the keyboard, so Ctrl+S saves nothing. */
  #dialogOpen: () => boolean;
  /** Called once the save out answers, for Sign out's save. */
  #afterSave: (() => void) | null = null;

  /** What Save sends now, in the order the page shows the cards. */
  changed = $derived.by(() => toSend(this.#board.documents, this.#view().data.cards));
  dirty = $derived.by(() => this.#board.documents.some(edited));
  /** Something the member did is waiting to be saved; a page read out of display order alone is not that. */
  unsaved = $derived.by(() => this.dirty && this.changed.length > 0);
  // Why the last save was not saved, from the action's answer. Both are written here too: Discard clears them, and an
  // answer that never reached the action sets them, until the next answer does.
  sessionEnded = $derived.by(() => this.#view().form?.save?.stopped === "session_ended");
  /** The member signed in before pictures could be added (`scope_missing`): signing in again grants them. */
  signInAgain = $derived.by(() => this.#view().form?.save?.stopped === "scope_missing");
  failure = $derived.by(() => (this.sessionEnded || this.signInAgain ? "" : (this.#view().form?.error ?? "")));
  // A partial save can have committed every card but still need its audience copies published. Keep that retry
  // available across failed requests, even when canonical saved refs leave no dirty drafts to send again.
  retryPending = $state(false);
  saveIncomplete = $derived.by(() => this.retryPending || this.#view().form?.save?.stopped === "pds_unreachable");
  saved = $derived.by(() => this.justSaved && !this.dirty && !this.saveIncomplete);
  showNotice = $derived.by(
    () =>
      !this.#view().data.asPublic &&
      (this.tooLarge ||
        this.sessionEnded ||
        this.signInAgain ||
        this.saveIncomplete ||
        this.failure !== "" ||
        this.dirty ||
        this.saved ||
        this.#board.canUndo),
  );
  /** What the notice says now. The region below is always on the page, so a change of its text is read out. */
  noticeText = $derived.by(() =>
    this.tooLarge || this.sessionEnded || this.signInAgain || this.saveIncomplete || this.failure !== ""
      ? "" // The "Not saved" alert is role="alert" and says it itself.
      : this.unsaved
        ? this.#board.unwritten.length > 0
          ? this.#board.unwritten.join(" ")
          : "Unsaved changes."
        : this.dirty
          ? "Nothing to save."
          : this.saved
            ? "Saved."
            : "",
  );
  saveDisabled = $derived.by(() => (this.changed.length === 0 && !this.saveIncomplete) || this.saving !== null);

  constructor(view: () => Pick<PageProps, "data" | "form">, board: BoardState, dialogOpen: () => boolean) {
    this.#view = view;
    this.#board = board;
    this.#dialogOpen = dialogOpen;
    this.retryPending = untrack(() => view().form?.save?.stopped === "pds_unreachable");

    // A reload that is not a save's (a theme change runs invalidateAll, and so does the way back from the public view)
    // merges in the reloaded cards for drafts with no edits. A save's own reload is reconciled once update() returns,
    // below, against the drafts as they are then.
    $effect.pre(() => {
      const cards = view().data.cards;
      if (view().data.asPublic) return;
      untrack(() => {
        if (this.saving === null) board.documents = draftsAfterReload(cards, $state.snapshot(board.documents));
      });
    });

    // Leaving the page loses unsaved words, so it asks first. The public preview is the same page, and its drafts stay.
    // The view toggle names the page by DID while the address may hold the handle, so the route id is what matches.
    beforeNavigate(({ to, cancel, willUnload }) => {
      const samePage = to?.route.id === page.route.id;
      // While a save is out the preview waits: its reload holds no cards, so the save's answer could not give the new
      // cards their rkeys and the next save would create them again.
      if (samePage && this.saving !== null) {
        cancel();
        return;
      }
      if (!this.dirty || samePage || signOut.leaving) return;
      // On an unload the browser asks itself (SvelteKit 3.2.0 beforeNavigate, `willUnload`).
      if (willUnload || !confirm("Leave this page? Your unsaved changes will be lost.")) cancel();
    });

    $effect(() => (this.unsaved && !view().data.asPublic ? offerSave(this.saveNow) : undefined));

    // The room the floating save bar takes at the window's bottom: its height and the 1.25rem it floats above the edge
    // (its bottom-5). Whatever scrolls into view (a focused control, a card the keyboard moved) stops above it (WCAG 2.2
    // SC 2.4.11 Focus Not Obscured), and a spacer at the page's end lets the last row of cards scroll clear of it. The
    // page's Content-Security-Policy refuses style attributes, so the room is set through the CSSOM, as a custom
    // property the spacer's height reads.
    $effect(() => {
      if (!this.showNotice || this.barHeight === 0) return;
      const root = document.documentElement.style;
      root.setProperty("--save-bar-space", `calc(${this.barHeight}px + 1.25rem)`);
      root.setProperty("scroll-padding-bottom", "var(--save-bar-space)");
      return () => {
        root.removeProperty("scroll-padding-bottom");
        root.removeProperty("--save-bar-space");
      };
    });
  }

  /** Clears why the last save failed, as Discard does. */
  clearOutcome() {
    this.tooLarge = false;
    this.failure = "";
    this.sessionEnded = false;
    this.signInAgain = false;
  }

  /**
   * Ctrl+S or Command+S saves while there is something to save and no save is out, instead of saving the web page.
   * A key something else has taken is left alone. While a dialog is open (Discard's question, the add dialog) the key
   * saves nothing, and does not open the browser's Save Page either.
   */
  saveShortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" || this.#view().data.asPublic) return;
    if (this.#dialogOpen()) {
      event.preventDefault();
      return;
    }
    if (this.saveDisabled) return;
    event.preventDefault();
    this.saveForm?.requestSubmit();
  };

  /** Sign out's save: the save bar's own submit, true once everything sent was saved. */
  saveNow = (): Promise<boolean> =>
    new Promise((done) => {
      this.#afterSave = () => {
        this.#afterSave = null;
        done(!this.unsaved && !this.saveIncomplete && this.#board.problems.size === 0);
      };
      this.saveForm?.requestSubmit();
      // The save refused to start (one already out, or too large): nothing will answer.
      if (this.saving === null) this.#afterSave();
    });

  /**
   * A browser scrolls only to bring a focused element into the window, so focus that moves to a card or the add tile
   * already in the window, under the bar, stays there: Chromium does not apply the scroll padding then. While the bar
   * shows, the card (or the tile) that takes focus is scrolled into view, which the padding stops above the bar.
   */
  revealFocus = (event: FocusEvent) => {
    // The words' editor scrolls its own caret into view; a tall card scrolled to its nearest edge would lose it.
    if (!this.showNotice || !(event.target instanceof HTMLElement) || event.target.isContentEditable) return;
    event.target
      .closest("[data-card-board] :is([data-board-cell], [data-board-add])")
      ?.scrollIntoView({ block: "nearest" });
  };

  save: SubmitFunction = ({ formData, cancel }) => {
    const board = this.#board;
    // One save at a time: a second one would send the same new cards again before the first gives them rkeys.
    if (this.saving !== null) {
      cancel();
      return;
    }
    // The gate refuses a body over the route's limit with a plain-text 413, which enhance cannot read, so a save
    // that large is stopped here and the words stay.
    this.tooLarge = saveBytes(formData) > MAX_SAVE_BYTES;
    if (this.tooLarge) {
      cancel();
      return;
    }
    // What this save sends, as the action will read it. The drafts can change while it is out.
    const sent = new SvelteMap(this.changed.map((entry) => [entry.id, entry]));
    this.saving = sent;
    this.justSaved = false;
    board.problems = new SvelteMap();
    return async ({ result, update }) => {
      try {
        // An error (the gate's plain-text 429 or 503, a crash, no network) would swap in the error page and lose
        // every draft, so it stays here (SvelteKit 3.2.0 src/runtime/app/forms/client.js, fallback_callback).
        if (result.type === "error") {
          this.sessionEnded = false;
          this.signInAgain = false;
          this.failure = "That didn't go through. Try again in a moment. Your words are still here.";
          return;
        }
        await update({ reset: false });
        if (result.type === "success") {
          const { data, form } = this.#view();
          // The save has answered for the delete; one that did not go through keeps its Undo in the "Not saved" bar.
          board.undoable = null;
          const deleted = new SvelteSet(form?.save?.deleted.map((entry) => entry.rkey));
          board.documents = draftsAfterSave(
            data.cards,
            $state.snapshot(board.documents),
            sent,
            deleted,
            form?.save?.saved ?? [],
          );
          board.problems = form?.save ? problemsOf(form.save, sent) : new SvelteMap();
          this.retryPending = form?.save?.stopped === "pds_unreachable";
          this.justSaved = board.problems.size === 0 && form?.save?.stopped === undefined;
        }
      } finally {
        this.saving = null;
        this.#afterSave?.();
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
}
