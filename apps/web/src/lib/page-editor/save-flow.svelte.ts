// Saving the page: what Save sends, the notice and save bar's state, the save's answer, and leaving with unsaved words.
import { cardVisibility, isVisibility, narrows, type Visibility } from "@unset-sh/authz/visibility";
import { tick, untrack } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { browser } from "$app/env";
import { beforeNavigate } from "$app/navigation";
import { page } from "$app/state";
import { offerSave, signOut } from "#lib/shell/unsaved.ts";
import type { SubmitFunction } from "$app/forms";
import type { Address } from "./target.ts";
import type { EditorView } from "./view.ts";
import type { BoardState } from "./board-state.svelte.ts";
import { draftsAfterReload, draftsAfterSave, edited, putBack, type Sent, saveBytes, toSend } from "./drafts.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";
import { problemsOf, type SaveAnswer, widenedReason } from "./refusals.ts";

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
  /** The floating save bar's height, while it shows. */
  barHeight = $state(0);

  #view: () => EditorView;
  #board: BoardState;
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
  /**
   * The page's level the member's unsaved words were written under. A new read moves it only while nothing is unsaved,
   * or once the member was told of the change: a save never takes words to more people than that.
   */
  #shownLevel = $state.raw<Visibility | null>(null);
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
  dirty = $derived.by(
    () =>
      this.#unsettled ||
      this.#board.documents.some((draft) => edited(draft) || putBack(draft, this.#out.get(draft.id))),
  );
  /** Something the member did is waiting to be saved; a page read out of display order alone is not that. */
  unsaved = $derived.by(() => this.dirty && (this.changed.length > 0 || this.#unsettled));
  // Why the last save was not saved, from the action's answer; Discard and an answer that never reached it write them
  // too.
  sessionEnded = $derived.by(() => this.#view().form?.save?.stopped === "session_ended");
  /** The member signed in before pictures could be added (`scope_missing`): signing in again grants them. */
  signInAgain = $derived.by(() => this.#view().form?.save?.stopped === "scope_missing");
  failure = $derived.by(() => (this.sessionEnded || this.signInAgain ? "" : (this.#view().form?.error ?? "")));
  // A partial save can commit every card yet still need its audience copies published; the retry outlives failed
  // requests.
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
  saveDisabled = $derived.by(
    () => (this.changed.length === 0 && !this.saveIncomplete && !this.#unsettled) || this.saving !== null,
  );

  constructor(
    view: () => EditorView,
    board: BoardState,
    dialogOpen: () => boolean,
    keepsEditor: (from: Address, to: Address) => boolean,
  ) {
    this.#view = view;
    this.#board = board;
    this.#dialogOpen = dialogOpen;
    this.#shownLevel = untrack(() => this.#levelNow());
    this.retryPending = untrack(() => view().form?.save?.stopped === "pds_unreachable");

    // A reload that is not a save's merges in the reloaded cards for unedited drafts; a save's own is reconciled below.
    $effect.pre(() => {
      const { cards, asPublic } = view().data;
      if (asPublic) return;
      untrack(() => {
        if (this.saving !== null || cards === this.#taken) return;
        this.#takeUnanswered();
        board.reconcile((drafts) => draftsAfterReload(this.#cards, drafts));
      });
    });

    $effect(() => {
      const level = this.#levelNow();
      if (!this.dirty && level !== null) this.#shownLevel = level;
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

    // The save bar's room (its height plus the 1.25rem it floats above the edge) keeps scrolled-to content clear of it
    // (WCAG 2.2 SC 2.4.11). The CSP refuses style attributes, so it is set through the CSSOM.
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

  /** Takes a new read of the page into the drafts for each save that got no answer: it shows whether that was written. */
  #takeUnanswered() {
    const { cards } = this.#view().data;
    if (cards === this.#taken) return;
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
  #problemsOf(save: Parameters<typeof problemsOf>[0], sent: ReadonlyMap<string, Sent>) {
    const entries = [...sent.values()];
    const cids = new SvelteMap(this.#board.documents.map((draft) => [draft.id, draft.cid]));
    const conflicts = save.conflicts.filter(({ index }) => {
      const entry = entries[index];
      if (entry === undefined || "delete" in entry || "place" in entry) return true;
      return (cids.get(entry.id) ?? entry.cid) === entry.cid;
    });
    return problemsOf({ ...save, conflicts }, sent);
  }

  /** The page's level as last read; null when that read failed. */
  #levelNow(): Visibility | null {
    const { pageLevel } = this.#view().data;
    return isVisibility(pageLevel) ? pageLevel : null;
  }

  /** Whom the editor shows as reading the card of draft `id`, for the save to name; "" when the page's level is unknown. */
  audienceOf = (id: string): Visibility | "" => {
    const own = this.#board.documents.find((draft) => draft.id === id)?.visibility ?? undefined;
    return this.#shownLevel === null ? "" : cardVisibility(this.#shownLevel, own);
  };

  /**
   * `problems` with, for each card more people would read now, who they are. The member is told of them here, so the
   * next press of Save names them.
   */
  #toldOfReaders(save: SaveAnswer, sent: ReadonlyMap<string, Sent>, problems: ReturnType<typeof problemsOf>) {
    const level = this.#levelNow();
    const widened = save.refused.filter(({ code }) => code === "audience_widened");
    if (level === null || widened.length === 0) return problems;
    const ids = [...sent.keys()];
    const byPage = this.#shownLevel !== null && narrows(level, this.#shownLevel);
    for (const { index } of widened) {
      const draft = this.#board.documents.find(({ id }) => id === ids[index]);
      const problem = problems.get(ids[index] ?? "");
      if (draft === undefined || problem === undefined) continue;
      draft.visibility = this.#cards.find(({ rkey }) => rkey === draft.rkey)?.visibility ?? null;
      const reason = widenedReason(cardVisibility(level, draft.visibility ?? undefined), byPage);
      problems.set(draft.id, { ...problem, reason });
    }
    this.#shownLevel = level;
    return problems;
  }

  /** Clears why the last save failed, as Discard does. */
  clearOutcome() {
    this.#unanswered = [];
    this.tooLarge = false;
    this.failure = "";
    this.sessionEnded = false;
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
   * Chromium applies scroll padding only to elements outside the window, so focus on a cell under the bar is scrolled
   * to.
   */
  revealFocus = (event: FocusEvent) => {
    // The words' editor scrolls its own caret into view.
    if (!this.showNotice || !(event.target instanceof HTMLElement) || event.target.isContentEditable) return;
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
    // The gate's plain-text 413 is unreadable to enhance, so a save over the limit is stopped here.
    this.tooLarge = saveBytes(formData) > MAX_SAVE_BYTES;
    if (this.tooLarge) {
      cancel();
      return;
    }
    // The drafts can change while the save is out.
    const sent = new SvelteMap(this.changed.map((entry) => [entry.id, entry]));
    this.saving = sent;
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
          this.signInAgain = false;
          this.failure = "That didn't go through. Try again in a moment. Your words are still here.";
          this.#unanswered = [...this.#unanswered, sent];
          return;
        }
        // In place: the form's address names what it saves, which need not be the page's own to the letter, and a visit
        // there would ask about the very words being saved.
        await update({ reset: false, navigate: false });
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
          const recovering = this.#unanswered.length > 0;
          this.#takeUnanswered();
          board.reconcile((drafts) => draftsAfterSave(this.#cards, drafts, sent, this.#gone, form?.save?.saved ?? []));
          board.problems = form?.save
            ? this.#toldOfReaders(form.save, sent, this.#problemsOf(form.save, sent))
            : new SvelteMap();
          this.retryPending = form?.save?.stopped === "pds_unreachable";
          this.justSaved = board.problems.size === 0 && form?.save?.stopped === undefined;
          // The page now shows what an unanswered save wrote, so what this one could not send yet can go. Not what the
          // member changed since pressing Save. It is one more save at most: nothing is unanswered by then.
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
