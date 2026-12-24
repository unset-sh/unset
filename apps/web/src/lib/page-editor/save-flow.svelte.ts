// Saving the page: what Save sends, the notice and save bar's state, the save's answer, and leaving with unsaved words.
import type { Visibility } from "@unset-sh/authz/visibility";
import { tick, untrack } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { browser } from "$app/env";
import { beforeNavigate } from "$app/navigation";
import { page } from "$app/state";
import { messageOf } from "#lib/errors/index.ts";
import { offerSave, signOut } from "#lib/shell/unsaved.ts";
import type { SubmitFunction } from "$app/forms";
import type { Address } from "./target.ts";
import type { EditorView } from "./view.ts";
import type { BoardState } from "./board-state.svelte.ts";
import type { Press } from "./press.ts";
import {
  type Draft,
  draftsAfterReload,
  draftsAfterSave,
  draftsAtLevels,
  edited,
  putBack,
  type Sent,
  saveBytes,
  toSend,
} from "./drafts.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";
import { problemsOf, type SaveAnswer, undeletedText } from "./refusals.ts";

/** The browser's platform: the User-Agent Client Hints brand where there is one, else navigator.platform. */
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
  /** The floating save bar's height with the space below it, while it shows. */
  barHeight = $state(0);

  #view: () => EditorView;
  #board: BoardState;
  #press: Press;
  /** Whether a dialog is open: its question owns the keyboard, so Ctrl+S saves nothing. */
  #dialogOpen: () => boolean;
  /** Called once the save out answers, for Sign out's save. */
  #afterSave: (() => void) | null = null;

  /** The rkeys this editor's saves deleted: a read kept from before a delete still holds them. */
  #gone = new SvelteSet<string>();
  /** What each save that got no answer sent, oldest first: any may be written, which the next read of the page tells. */
  #unanswered = $state.raw<readonly ReadonlyMap<string, Sent>[]>([]);
  /** What may be written without the page knowing: the save that is out, over those that got no answer. */
  #out = $derived(new SvelteMap([...this.#unanswered, this.saving ?? []].flatMap((sent) => [...sent])));
  /** The page's cards as last taken into the drafts, to tell a new read from the one kept when a reload fails. */
  #taken: EditorView["data"]["cards"] | null = null;
  #cards = $derived.by(() => this.#view().data.cards.filter((card) => !this.#gone.has(card.rkey)));
  /** What Save sends now, in the order the page shows the cards. */
  changed = $derived.by(() => toSend(this.#board.documents, this.#cards, this.#out));
  /** The keys of the new cards a save without an answer may have made. */
  #made = $derived(new SvelteSet([...this.#out.values()].flatMap((entry) => ("key" in entry && entry.key) || [])));
  /**
   * A new card was deleted, or its words cleared, here after a save that got no answer: only the next read of the page
   * tells whether there is a card to delete, so Save has something to do although it has nothing to send for it.
   */
  #unsettled = $derived.by(() => {
    const sending = new SvelteSet(this.changed.map((entry) => entry.id));
    return this.#unanswered.some((sent) =>
      [...sent.values()].some((entry) => "key" in entry && !sending.has(entry.id)),
    );
  });
  /** A draft holds an edit, or was put back while a save that changed it is not known to have failed. */
  dirty = $derived.by(() => this.#unsettled || this.#board.documents.some(this.#waiting));
  /** Something the member did is waiting to be saved; a page read out of display order alone is not that. */
  unsaved = $derived.by(() => this.dirty && (this.changed.length > 0 || this.#unsettled));
  // Why the last save was not saved, from the action's answer; Discard and an answer that never reached it write them
  // too.
  sessionEnded = $derived.by(() => this.#view().form?.save?.stopped === "signed_out");
  /** The member's own server ended unset's access; this browser is still signed in. */
  reconnect = $derived.by(() => this.#view().form?.save?.stopped === "session_ended");
  /** The member signed in before pictures could be added (`scope_missing`): signing in again grants them. */
  signInAgain = $derived.by(() => this.#view().form?.save?.stopped === "scope_missing");
  failure = $derived.by(() =>
    this.sessionEnded || this.reconnect || this.signInAgain ? "" : (this.#view().form?.error ?? ""),
  );
  // A partial save can commit every card yet still need its audience copies published; the retry outlives failed
  // requests.
  retryPending = $state(false);
  saveIncomplete = $derived.by(() => this.retryPending || this.#view().form?.save?.stopped === "pds_unreachable");
  /**
   * The bar offers Retry. Not while this browser is signed in to another account: a retry is refused then, so the bar
   * says that instead, and what is incomplete waits for the member's own next save.
   */
  offersRetry = $derived.by(() => this.saveIncomplete && this.failure !== messageOf("account.changed"));
  /** What became of the cards the last save should have deleted, when their deletion did not finish. */
  undeleted = $derived.by(() => (this.dirty ? undeletedText(this.#view().form?.save?.undeleted) : ""));
  saved = $derived.by(() => this.justSaved && !this.dirty && !this.saveIncomplete);
  /** The save bar says why the whole save failed, in place of what it says of each card. */
  alerting = $derived.by(
    () =>
      this.tooLarge ||
      this.sessionEnded ||
      this.reconnect ||
      this.signInAgain ||
      this.saveIncomplete ||
      this.undeleted !== "" ||
      this.failure !== "",
  );
  showNotice = $derived.by(
    () => !this.#view().data.asPublic && (this.alerting || this.dirty || this.saved || this.#board.canUndo),
  );
  /** The save bar is on the page: as `showNotice`, but it neither comes nor goes under a press. */
  barShown = $state(false);
  /** What the notice says now. The region below is always on the page, so a change of its text is read out. */
  noticeText = $derived.by(() =>
    this.alerting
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
  saveDisabled = $derived.by(
    () => (this.changed.length === 0 && !this.saveIncomplete && !this.#unsettled) || this.saving !== null,
  );

  constructor(
    view: () => EditorView,
    board: BoardState,
    dialogOpen: () => boolean,
    keepsEditor: (from: Address, to: Address) => boolean,
    press: Press,
  ) {
    this.#press = press;
    this.#view = view;
    this.#board = board;
    this.#dialogOpen = dialogOpen;
    this.retryPending = untrack(() => view().form?.save?.stopped === "pds_unreachable");
    this.barShown = untrack(() => this.showNotice);
    $effect.pre(() => {
      const show = this.showNotice;
      press.after(() => (this.barShown = show));
    });

    // A reload that is not a save's merges in the reloaded cards for unedited drafts; a save's own is reconciled below.
    $effect.pre(() => {
      const { cards, asPublic } = view().data;
      if (asPublic) return;
      untrack(() => {
        if (this.saving !== null || cards === this.#taken) return;
        this.#takeUnanswered();
        board.reconcile((drafts) => draftsAfterReload(this.#cards, drafts));
        this.#readLevels();
      });
    });

    $effect(() => {
      for (const draft of board.documents) board.readers.note(draft, this.#waiting(draft));
    });

    // Leaving asks first. A visit that keeps the editor keeps its drafts, as the public preview does; the route id
    // matches it, since the view toggle names the page by DID while the address may hold the handle.
    beforeNavigate(({ to, cancel, willUnload }) => {
      const samePage = to !== null && to.route.id === page.route.id && keepsEditor(page.url, to.url);
      // The preview waits for a save: its reload holds no cards, so new cards would not get their rkeys.
      if (samePage && this.saving !== null) {
        cancel();
        return;
      }
      if (!this.dirty || samePage || signOut.leaving) return;
      // On an unload the browser asks itself.
      if (willUnload || !confirm("Leave this page? Your unsaved changes will be lost.")) cancel();
    });

    $effect(() => (this.unsaved && !view().data.asPublic ? offerSave(this.saveNow) : undefined));

    // The save bar's room keeps scrolled-to content clear of it (WCAG 2.2 SC 2.4.11). The CSP refuses style attributes,
    // so it is set through the CSSOM.
    $effect(() => {
      if (!this.barShown || this.barHeight === 0) return;
      const root = document.documentElement.style;
      root.setProperty("--save-bar-space", `${this.barHeight}px`);
      root.setProperty("scroll-padding-bottom", "var(--save-bar-space)");
      return () => {
        root.removeProperty("scroll-padding-bottom");
        root.removeProperty("--save-bar-space");
      };
    });
  }

  /** Takes a new read of the page into the drafts for each save that got no answer: it shows whether that was written. */
  #takeUnanswered() {
    const { cards } = this.#view().data;
    this.#taken = cards;
    const held = new SvelteSet(cards.map((card) => card.rkey));
    for (const sent of this.#unanswered) {
      for (const entry of sent.values()) if ("delete" in entry && !held.has(entry.rkey)) this.#gone.add(entry.rkey);
      this.#board.reconcile((drafts) => draftsAfterSave(this.#cards, drafts, sent, this.#gone, [], this.#made));
    }
    this.#unanswered = [];
  }

  /**
   * The answer's problems, without the conflicts an earlier save of ours made: its answer was lost, so this one named
   * the version before it, and the page now shows the draft standing on what it wrote.
   */
  #problemsOf(save: SaveAnswer, sent: ReadonlyMap<string, Sent>) {
    const entries = [...sent.values()];
    const cids = new SvelteMap(this.#board.documents.map((draft) => [draft.id, draft.cid]));
    const conflicts = save.conflicts.filter(({ index }) => {
      const entry = entries[index];
      if (entry === undefined || "delete" in entry || "place" in entry) return true;
      return (cids.get(entry.id) ?? entry.cid) === entry.cid;
    });
    // Its readers are no fault of the card's: their warning is kept apart (card-readers.svelte.ts).
    const refused = save.refused.filter(({ code }) => code !== "audience_widened");
    return problemsOf({ ...save, conflicts, refused }, sent, this.#view().data.pageGone === true);
  }

  /** Takes who reads each card from a new read of the page. */
  #readLevels() {
    this.#board.reconcile((drafts) => draftsAtLevels(this.#cards, drafts));
    this.#board.readers.settle(this.#board.documents);
  }

  /** Whether the card of `draft` holds, or may hold, something the page does not. */
  #waiting = (draft: Draft): boolean => edited(draft) || putBack(draft, this.#out.get(draft.id));

  /**
   * Whom a save of the card of draft `id` names as its readers: who the editor showed, or who its warning names while
   * that is on the screen, as only a press of Save sends the form then.
   */
  audienceOf = (id: string): Visibility | "" => {
    const draft = this.#board.documents.find((each) => each.id === id);
    return draft === undefined ? "" : this.#board.readers.named(draft, !this.alerting);
  };

  /** Clears why the last save failed, as Discard does. */
  clearOutcome() {
    this.#unanswered = [];
    this.tooLarge = false;
    this.failure = "";
    this.sessionEnded = false;
    this.reconnect = false;
    this.signInAgain = false;
  }

  /** Ctrl+S or Command+S saves when there is something to save; while a dialog is open it saves nothing. */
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

  /**
   * Sign out's save: the save bar's own submit, true once everything sent was saved. It is not the member's answer to a
   * warning about a card's readers, so it sends nothing while one is on the screen.
   */
  saveNow = (): Promise<boolean> =>
    new Promise((done) => {
      if (!this.alerting && this.#board.documents.some((draft) => this.#board.readers.warningOf(draft) !== undefined)) {
        done(false);
        return;
      }
      this.#afterSave = () => {
        this.#afterSave = null;
        done(!this.unsaved && !this.saveIncomplete && this.#board.problems.size === 0);
      };
      this.saveForm?.requestSubmit();
      // The save refused to start (one already out, or too large): nothing will answer.
      if (this.saving === null) this.#afterSave();
    });

  /**
   * Chromium applies scroll padding only to elements outside the window, so focus on a cell under the bar is scrolled
   * to. What a press focuses was in view where it was pressed, and must stay there for the click.
   */
  revealFocus = (event: FocusEvent) => {
    // The words' editor scrolls its own caret into view.
    if (!this.barShown || this.#press.down || !(event.target instanceof HTMLElement) || event.target.isContentEditable)
      return;
    event.target
      .closest("[data-card-board] :is([data-board-cell], [data-board-add])")
      ?.scrollIntoView({ block: "nearest" });
  };

  save: SubmitFunction = ({ formData, cancel }) => {
    const board = this.#board;
    // One save at a time: a second would send the same new cards again before the first gives them rkeys.
    if (this.saving !== null) {
      cancel();
      return;
    }
    // As the form named the readers (`audienceOf`).
    const accepting = !this.alerting;
    // The gate's plain-text 413 is unreadable to enhance, so a save over the limit is stopped here.
    this.tooLarge = saveBytes(formData) > MAX_SAVE_BYTES;
    if (this.tooLarge) {
      cancel();
      return;
    }
    // The drafts can change while the save is out.
    const sent = new SvelteMap(this.changed.map((entry) => [entry.id, entry]));
    this.saving = sent;
    if (accepting) board.readers.accept(board.documents);
    const undoable = board.undoable;
    const asSent = JSON.stringify(board.documents);
    let finish = false;
    this.justSaved = false;
    board.problems = new SvelteMap();
    return async ({ result, update }) => {
      try {
        // An error (plain-text 429 or 503, a crash, no network) would swap in the error page and lose every draft.
        if (result.type === "error") {
          this.sessionEnded = false;
          this.reconnect = false;
          this.signInAgain = false;
          this.failure = "That didn't go through. Try again in a moment. Your words are still here.";
          this.#unanswered = [...this.#unanswered, sent];
          return;
        }
        // In place: the form's address names what it saves, which need not be the page's own to the letter, and a visit
        // there would ask about the very words being saved.
        const before = this.#view().data.cards;
        await update({ reset: false, navigate: false });
        // A read that failed leaves the cards as they were, and settles nothing.
        const read = this.#view().data.cards !== before;
        if (!read) board.keepPicturesLeft(this.#view().form?.save ?? {});
        // The server's own failure without a word on what was written: the store may still have taken the save.
        if (result.type === "failure" && result.status >= 500 && !this.#view().form?.save) {
          this.#unanswered = [...this.#unanswered, sent];
        }
        if (result.type === "success") {
          const { form } = this.#view();
          // An Undo from before the submit goes with it; one of a later change stays. One that did not go through keeps
          // its Undo in the "Not saved" bar.
          if (board.undoable === undoable) board.undoable = null;
          for (const entry of form?.save?.deleted ?? []) this.#gone.add(entry.rkey);
          const untouched = JSON.stringify(board.documents) === asSent;
          const recovering = read && this.#unanswered.length > 0;
          if (read) this.#takeUnanswered();
          board.reconcile((drafts) => draftsAfterSave(this.#cards, drafts, sent, this.#gone, form?.save?.saved ?? []));
          board.problems = form?.save ? this.#problemsOf(form.save, sent) : new SvelteMap();
          if (read) this.#readLevels();
          const ids = [...sent.keys()];
          const wider = form?.save?.refused.filter(({ code }) => code === "audience_widened") ?? [];
          for (const { index } of wider) board.readers.refuse(ids[index] ?? "");
          this.retryPending = form?.save?.stopped === "pds_unreachable";
          this.justSaved = board.problems.size === 0 && wider.length === 0 && form?.save?.stopped === undefined;
          // The page was read and shows what an unanswered save wrote, so what this one could not send yet can go. Not
          // what the member changed since pressing Save. It is one more save at most: nothing is unanswered by then.
          finish = recovering && untouched && this.justSaved;
        }
      } finally {
        this.saving = null;
        if (finish && this.unsaved) {
          // The save form's fields follow the drafts.
          await tick();
          this.saveForm?.requestSubmit();
        }
        if (this.saving === null) this.#afterSave?.();
        // The Save button's focus goes with its notice, so the answering notice takes it; typing keeps the caret.
        await tick();
        const active = document.activeElement;
        if (active === null || active === document.body || !active.isConnected) {
          document.getElementById("save-notice")?.focus();
        }
      }
    };
  };
}
