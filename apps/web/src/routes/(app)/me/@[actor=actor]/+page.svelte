<script lang="ts">
  import { flushSync, tick, untrack } from "svelte";
  import { goPending, singleKeysOn } from "#lib/shell/shortcuts.ts";
  import { createAttachmentKey } from "svelte/attachments";
  import { prefersReducedMotion } from "svelte/motion";
  import { SvelteSet } from "svelte/reactivity";
  import { browser } from "$app/env";
  import { enhance } from "$app/forms";
  import { beforeNavigate } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { isErrorCode, messageOf } from "#lib/errors/index.ts";
  import { CARD_TYPES, type CardSize, type Surface } from "@unset-sh/card-grid";
  import type { OwnedCard, PublicCard } from "#lib/card-board/cards.ts";
  import {
    type ArticleContent,
    type CodeContent,
    CONTACT_LIMITS,
    type ItemContent,
    LINKS_LIMITS,
    PICTURES_LIMITS,
    PROJECTS_LIMITS,
    SKILLS_LIMITS,
    withPicturesShow,
    withProjectsShow,
    withShow,
  } from "#lib/card-board/content.ts";
  import type { Gesture } from "#lib/card-board/drag.ts";
  import {
    LibraryFile,
    reusePicture,
    type Uploaded,
    type UploadedFile,
    uploadPicture,
  } from "#lib/image-library/upload.ts";
  import { arrange, COLUMNS, layoutField, type Move, sameLayout, type Shown } from "#lib/card-board/layout.ts";
  import BoardHandles from "#lib/components/profile/board-handles.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import CardBoard from "#lib/components/profile/card-board.svelte";
  import ProfileCard from "#lib/components/profile/cards/profile-card.svelte";
  import { NEW_TAB_NOTE } from "#lib/components/profile/cards/bodies.ts";
  import { type ItemEditor, itemId, pictureFileId } from "#lib/components/profile/cards/item-editor.ts";
  import ArticleBody from "#lib/components/profile/cards/article-body.svelte";
  import CodeDialog from "#lib/components/profile/cards/code-dialog.svelte";
  import ContactBody from "#lib/components/profile/cards/contact-body.svelte";
  import LinksBody from "#lib/components/profile/cards/links-body.svelte";
  import PicturesBody from "#lib/components/profile/cards/pictures-body.svelte";
  import ProjectsBody from "#lib/components/profile/cards/projects-body.svelte";
  import SkillsBody from "#lib/components/profile/cards/skills-body.svelte";
  import { CARD_KINDS, cardName, KIND_ORDER } from "#lib/components/profile/cards/registry.ts";
  import {
    type CardActions,
    type CardPrivacy,
    levelName,
    cardContribution,
    type ItemsActions,
    cardGroups,
    LINKS_SHOW_OPTIONS,
    PICTURES_SHOW_OPTIONS,
    PROJECTS_SHOW_OPTIONS,
    PRIVACY_NAMES,
    showChoices,
    SURFACE_NAMES,
  } from "#lib/components/profile/card-actions.ts";
  import CardMenu from "#lib/components/profile/card-menu.svelte";
  import MarkdownDialog from "#lib/components/profile/markdown-dialog.svelte";
  import ProfileHeader from "#lib/components/profile/profile-header.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Dialog from "@unset-sh/ui/components/ui/dialog/index.js";
  import { Kbd } from "@unset-sh/ui/components/ui/kbd/index.js";
  import type { WordsActions } from "#lib/components/markdown-body/index.ts";
  import { TextCard } from "#lib/components/text-card/index.ts";
  import { offerPageAction } from "#lib/shell/commands.ts";
  import { contextActions } from "#lib/shell/context-menu.ts";
  import type { PageProps, SubmitFunction } from "./$types";
  import {
    addedDraft,
    type Draft,
    type Sent,
    draftsAfterReload,
    draftsAfterSave,
    draftsAfterDelete,
    draftsAfterDiscard,
    draftsAfterDrag,
    draftsAfterMove,
    draftsAfterResize,
    draftsAfterSize,
    edited,
    openedDrafts,
    rulesOf,
    saveBytes,
    shown,
    toSend,
    unfinished,
  } from "./drafts.ts";
  import { cardTextRefusal, MAX_SAVE_BYTES, MAX_TEXT_GRAPHEMES } from "./limits.ts";
  import { type Problem, problemsOf } from "./refusals.ts";
  import { opOf } from "./save-form.ts";
  import { keepsSelection } from "./selection.ts";

  let { data, form }: PageProps = $props();

  /** Plain counter for the ids of cards not saved yet; never read by the template. */
  let nextDraft = 0;
  const added = (drafts: readonly Draft[], kind: Kind = "text"): Draft =>
    addedDraft(drafts, `draft-${nextDraft++}`, kind);
  const opened = (cards: readonly OwnedCard[]): Draft[] => (cards.length > 0 ? openedDrafts(cards) : [added([])]);

  /** The cards as the member edits them. They outlive a reload of the page's data, which never drops typed words. */
  let documents = $state<Draft[]>(untrack(() => opened(data.cards)));
  /** What the save that is out sent for each card, by draft id; null when no save is out. */
  let saving = $state.raw<ReadonlyMap<string, Sent> | null>(null);
  let tooLarge = $state(false);
  /**
   * The cards the last save left unwritten and why, by draft id. A card that sent words or content shows its own while
   * it holds what was sent; any other shows it until the next save.
   */
  let problems = $state.raw<ReadonlyMap<string, Problem>>(new Map());
  const problemOf = (draft: Draft): Problem | undefined => {
    const found = problems.get(draft.id);
    if (found === undefined || (found.text !== undefined && found.text !== draft.text)) return undefined;
    return found.content === undefined || found.content === JSON.stringify(draft.content) ? found : undefined;
  };
  /** A card's name, by its place in the page's reading order. */
  const nameAt = (index: number) => `Card ${index + 1}`;
  /** The "Preview as" switch, in order. */
  const PREVIEWS = [
    ["public", "Public"],
    ["followers", "Followers"],
    ["friends", "Friends"],
    ["chosen", "Close friends"],
    ["me", "Me"],
  ] as const;
  /** The cards on the grid, in reading order, which a move keeps the same as the order they show in. */
  const placed = $derived(shown(documents));
  /**
   * What the save bar says of each card the last save left unwritten: its name and why. A deleted card has left the
   * grid, so it is named by its kind.
   */
  const unwritten = $derived([
    ...placed.flatMap(({ item, index }) => {
      const problem = problemOf(item);
      return problem === undefined ? [] : [`${nameAt(index)} couldn't be saved: ${problem.reason}`];
    }),
    ...documents.flatMap((draft) => {
      const problem = draft.deleted ? problemOf(draft) : undefined;
      return problem === undefined
        ? []
        : [`${cardName(draft.card.kind)}, deleted, couldn't be saved: ${problem.reason}`];
    }),
  ]);
  /** What each card's editor offers its right-click menu, by draft id; an entry is null until that editor exists. */
  let words = $state<Record<string, WordsActions | null | undefined>>({});
  /** The control a card's menu hands focus to when it closes, by id; null leaves it to the menu. */
  let focusAfterMenu: string | null = null;
  /** What the last card action did, read out by assistive technology. */
  let announcement = $state("");
  /** The last save went through. */
  let justSaved = $state(false);
  /**
   * What the member last deleted (a card, or an item of one), which the save bar's Undo brings back: what to call it,
   * the drafts before and after, and the id that takes focus once it is back. Undo stays, with no time limit (WCAG 2.2
   * SC 2.2.1), until the next change or a save that goes through: any change to the drafts ends it.
   */
  let undoable = $state.raw<{ what: string; before: Draft[]; after: string; focus: string } | null>(null);
  const canUndo = $derived(undoable !== null && JSON.stringify(documents) === undoable.after);

  // A reload that is not a save's (a theme change runs invalidateAll, and so does the way back from the public view)
  // merges in the reloaded cards for drafts with no edits. A save's own reload is reconciled once update() returns,
  // below, against the drafts as they are then.
  $effect.pre(() => {
    const cards = data.cards;
    if (data.asPublic) return;
    untrack(() => {
      if (saving === null) documents = draftsAfterReload(cards, $state.snapshot(documents));
    });
  });

  /** What Save sends now, in the order the page shows the cards. */
  const changed = $derived(toSend(documents, data.cards));
  const dirty = $derived(documents.some(edited));
  /** Something the member did is waiting to be saved; a page read out of display order alone is not that. */
  const unsaved = $derived(dirty && changed.length > 0);
  // Why the last save was not saved, from the action's answer. Both are written here too: Discard clears them, and an
  // answer that never reached the action sets them, until the next answer does.
  let sessionEnded = $derived(form?.save?.stopped === "session_ended");
  /** The member signed in before pictures could be added (`scope_missing`): signing in again grants them. */
  let signInAgain = $derived(form?.save?.stopped === "scope_missing");
  let failure = $derived(sessionEnded || signInAgain ? "" : (form?.error ?? ""));
  // A partial save can have committed every card but still need its audience copies published. Keep that retry
  // available across failed requests, even when canonical saved refs leave no dirty drafts to send again.
  let retryPending = $state(untrack(() => form?.save?.stopped === "pds_unreachable"));
  const saveIncomplete = $derived(retryPending || form?.save?.stopped === "pds_unreachable");
  const saved = $derived(justSaved && !dirty && !saveIncomplete);
  const showNotice = $derived(
    !data.asPublic &&
      (tooLarge || sessionEnded || signInAgain || saveIncomplete || failure !== "" || dirty || saved || canUndo),
  );
  /** What the notice says now. The region below is always on the page, so a change of its text is read out. */
  const noticeText = $derived(
    tooLarge || sessionEnded || signInAgain || saveIncomplete || failure !== ""
      ? "" // The "Not saved" alert is role="alert" and says it itself.
      : unsaved
        ? unwritten.length > 0
          ? `${unwritten.join(". ")}.`
          : "Unsaved changes."
        : dirty
          ? "Nothing to save."
          : saved
            ? "Saved."
            : "",
  );
  const publicRules = (card: PublicCard) => CARD_TYPES[card.kind];
  const publicPlaced = $derived(arrange(data.publicCards, (card) => card.layout ?? null, publicRules));

  /** Says `message`, again when it repeats the last one: a live region reads a change, and the same text is none. */
  async function announce(message: string) {
    announcement = "";
    await tick();
    announcement = message;
  }

  // Leaving the page loses unsaved words, so it asks first. The public preview is the same page, and its drafts stay.
  // The view toggle names the page by DID while the address may hold the handle, so the route id is what matches.
  beforeNavigate(({ to, cancel, willUnload }) => {
    const samePage = to?.route.id === page.route.id;
    // While a save is out the preview waits: its reload holds no cards, so the save's answer could not give the new
    // cards their rkeys and the next save would create them again.
    if (samePage && saving !== null) {
      cancel();
      return;
    }
    if (!dirty || samePage) return;
    // On an unload the browser asks itself (SvelteKit 3.2.0 beforeNavigate, `willUnload`).
    if (willUnload || !confirm("Leave this page? Your unsaved changes will be lost.")) cancel();
  });

  // Discarding unsaved words asks first; the "Nothing to save" notice has no words to lose and discards at once.
  let confirmingDiscard = $state(false);

  /** Puts the page back as it opened: saved cards as they were, and every card not saved yet gone. */
  function discard() {
    const kept = draftsAfterDiscard($state.snapshot(documents));
    documents = kept.length > 0 ? kept : [added([])];
    undoable = null;
    openItem = null;
    tooLarge = false;
    failure = "";
    sessionEnded = false;
    signInAgain = false;
    problems = new Map();
  }

  /** The save bar's own form, which Ctrl+S (Command+S on a Mac) submits from anywhere on the page. */
  let saveForm = $state<HTMLFormElement>();
  /**
   * The browser's platform: the User-Agent Client Hints brand where the browser has one ("macOS"), else
   * navigator.platform ("MacIntel", "iPhone"), which MDN gives for choosing between ⌘ and Ctrl in a shortcut's label.
   */
  const platform = browser
    ? ((navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ??
      navigator.platform)
    : "";
  /** The save shortcut as the Save button shows it; aria-keyshortcuts names both to assistive technology. */
  const saveKeys = /^(mac|iphone|ipad)/i.test(platform) ? "⌘ S" : "Ctrl S";

  /**
   * Ctrl+S or Command+S saves while there is something to save and no save is out, instead of saving the web page.
   * A key something else has taken is left alone. While a dialog is open (Discard's question, the add dialog) the key
   * saves nothing, and does not open the browser's Save Page either.
   */
  function saveShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" || data.asPublic) return;
    if (confirmingDiscard || adding || editingMarkdown || editingCode) {
      event.preventDefault();
      return;
    }
    if ((changed.length === 0 && !saveIncomplete) || saving !== null) return;
    event.preventDefault();
    saveForm?.requestSubmit();
  }

  /** The floating save bar's height, while it shows. */
  let barHeight = $state(0);
  // The room the floating save bar takes at the window's bottom: its height and the 1.25rem it floats above the edge
  // (its bottom-5). Whatever scrolls into view (a focused control, a card the keyboard moved) stops above it (WCAG 2.2
  // SC 2.4.11 Focus Not Obscured), and a spacer at the page's end lets the last row of cards scroll clear of it. The
  // page's Content-Security-Policy refuses style attributes, so the room is set through the CSSOM, as a custom
  // property the spacer's height reads.
  $effect(() => {
    if (!showNotice || barHeight === 0) return;
    const root = document.documentElement.style;
    root.setProperty("--save-bar-space", `calc(${barHeight}px + 1.25rem)`);
    root.setProperty("scroll-padding-bottom", "var(--save-bar-space)");
    return () => {
      root.removeProperty("scroll-padding-bottom");
      root.removeProperty("--save-bar-space");
    };
  });

  /**
   * A browser scrolls only to bring a focused element into the window, so focus that moves to a card or the add tile
   * already in the window, under the bar, stays there: Chromium does not apply the scroll padding then. While the bar
   * shows, the card (or the tile) that takes focus is scrolled into view, which the padding stops above the bar.
   */
  function revealFocus(event: FocusEvent) {
    // The words' editor scrolls its own caret into view; a tall card scrolled to its nearest edge would lose it.
    if (!showNotice || !(event.target instanceof HTMLElement) || event.target.isContentEditable) return;
    event.target
      .closest("[data-card-board] :is([data-board-cell], [data-board-add])")
      ?.scrollIntoView({ block: "nearest" });
  }

  const save: SubmitFunction = ({ formData, cancel }) => {
    // One save at a time: a second one would send the same new cards again before the first gives them rkeys.
    if (saving !== null) {
      cancel();
      return;
    }
    // The gate refuses a body over the route's limit with a plain-text 413, which enhance cannot read, so a save
    // that large is stopped here and the words stay.
    tooLarge = saveBytes(formData) > MAX_SAVE_BYTES;
    if (tooLarge) {
      cancel();
      return;
    }
    // What this save sends, as the action will read it. The drafts can change while it is out.
    const sent = new Map(changed.map((entry) => [entry.id, entry]));
    saving = sent;
    justSaved = false;
    problems = new Map();
    return async ({ result, update }) => {
      try {
        // An error (the gate's plain-text 429 or 503, a crash, no network) would swap in the error page and lose
        // every draft, so it stays here (SvelteKit 3.2.0 src/runtime/app/forms/client.js, fallback_callback).
        if (result.type === "error") {
          sessionEnded = false;
          signInAgain = false;
          failure = "That didn't go through. Try again in a moment. Your words are still here.";
          return;
        }
        await update({ reset: false });
        if (result.type === "success") {
          // The save has answered for the delete; one that did not go through keeps its Undo in the "Not saved" bar.
          undoable = null;
          const deleted = new Set(form?.save?.deleted.map((entry) => entry.rkey));
          documents = draftsAfterSave(data.cards, $state.snapshot(documents), sent, deleted, form?.save?.saved ?? []);
          problems = form?.save ? problemsOf(form.save, sent) : new Map();
          retryPending = form?.save?.stopped === "pds_unreachable";
          justSaved = problems.size === 0 && form?.save?.stopped === undefined;
        }
      } finally {
        saving = null;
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

  /** The kinds of card the add dialog lists, every one, in the registry's order with its names, icons and descriptions. */
  type Kind = (typeof KIND_ORDER)[number];

  /** The add dialog is open: from the add tile, N on the board, or the palette's "Add a card". */
  let adding = $state(false);
  /** The card just added: brand rises it in once (data-new), unless motion is unwelcome. */
  let fresh = $state<string | null>(null);
  /** The card the add dialog added, which takes focus once the dialog closes. */
  let addedNow: Draft | null = null;

  // The palette offers "Add a card" while the editor is open.
  $effect(() => {
    if (data.asPublic || data.profile === null) return;
    return offerPageAction({
      id: "add-card",
      group: "do",
      label: "Add a card",
      icon: "add",
      keywords: ["new card"],
      run: () => (adding = true),
    });
  });

  /**
   * Adds an empty card of `type` after the others, at its kind's starting size, selected, and closes the dialog, which
   * hands it focus (focusAdded).
   */
  function addCard(type: Kind) {
    const draft = added(documents, type);
    documents.push(draft);
    selected = draft.id;
    fresh = prefersReducedMotion.current ? null : draft.id;
    addedNow = draft;
    adding = false;
    const { w, h } = CARD_TYPES[type].initial;
    void announce(`${cardName(type)}, ${w} wide, ${h} tall added. Not saved yet.`);
  }

  /**
   * Once the add dialog closes on a new card, the card (selected by addCard, so its handles and add row show) scrolls
   * to the middle of the window once the page shows it, smoothly unless motion is unwelcome, and its first useful
   * control takes focus: the add row of a card of items, the code form of a code card, the form of an article card,
   * which needs an address and a title before it can be saved, and otherwise the card. Bits UI's own return of focus to
   * the dialog's opener is held back, so it cannot land after the card's form opens; it does so only when the dialog
   * closed without a card.
   */
  async function focusAdded(event: Event) {
    const draft = addedNow;
    addedNow = null;
    if (draft === null) return;
    event.preventDefault();
    await tick();
    const cell = document.getElementById(cellId(draft));
    if (cell === null) return;
    cell.focus({ preventScroll: true });
    cell.scrollIntoView({ block: "center", behavior: prefersReducedMotion.current ? "instant" : "smooth" });
    const kind = draft.card.kind;
    if (kind === "code") editCode(draft);
    else if (kind === "article") openForm(draft, 0, true);
    else if (kind === "links" || kind === "contact" || kind === "skills" || kind === "projects") {
      document.getElementById(`${cellId(draft)}-item-add`)?.focus({ preventScroll: true });
    }
  }

  /**
   * N opens the add dialog while focus is on the page or the board, outside a field, the words or a dialog. Ctrl+N and
   * Command+N stay the browser's.
   */
  function addShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== "n") return;
    const target = event.target;
    if (data.asPublic || dragging !== null || !(target instanceof HTMLElement) || !singleKeysOn()) return;
    if (goPending()) return;
    if (target !== document.body && target.closest("[data-card-board]") === null) return;
    if (target.isContentEditable || target.matches("input, textarea, select")) return;
    event.preventDefault();
    adding = true;
  }

  /** Ctrl+Z or Command+Z undoes the last change to the board, outside a field or the words, where it undoes typing. */
  function undoShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z" || data.asPublic || !canUndo) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select")))
      return;
    event.preventDefault();
    void undo();
  }

  /**
   * Delete or Backspace (the Mac's Delete key) deletes the selected card, wherever focus sits on the board or the page,
   * unless it is in a field or the words' editor, where the key edits text. Undo in the save bar brings it back.
   */
  function deleteShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    const target = event.target;
    if (data.asPublic || dragging !== null || selected === null || !(target instanceof HTMLElement)) return;
    if (target !== document.body && target.closest("[data-card-board]") === null) return;
    if (target.isContentEditable || target.matches("input, textarea, select")) return;
    const draft = documents.find((each) => each.id === selected);
    if (draft === undefined) return;
    event.preventDefault();
    const next = remove(draft);
    void tick().then(() => document.getElementById(next)?.focus());
  }

  const cellId = (draft: Draft) => `card-${draft.id}`;
  const MOVED: Record<Move, string> = {
    left: "moved left",
    right: "moved right",
    up: "moved up",
    down: "moved down",
    wider: "made wider",
    narrower: "made narrower",
  };

  /** The card the member is working on: brand draws its ring and the pointer's handles. Null when none is. */
  let selected = $state<string | null>(null);

  /** The item whose form is open, in the card with that draft id: its index, or "add" for a new one. */
  let openItem = $state<{ id: string; which: number | "add" } | null>(null);
  /** Where the sticky header ends in the window, measured when an item's form opens, which keeps clear of it. */
  let headerBottom = $state(0);
  /** The room an item's form keeps clear of: the header at the top, the save bar and its gap at the bottom. */
  const itemPadding = $derived({ top: headerBottom, bottom: showNotice ? barHeight + 20 : 0 });

  /**
   * The cell that takes focus when the open form closes, because a menu row opened it: Bits would hand focus back to
   * that row, which is gone by then. Null when the item itself opened it, which takes focus back.
   */
  let focusAfterForm: string | null = null;

  /**
   * Opens the form of the card's item `which`, or closes the card's form (null); the card stays selected. A form a menu
   * row opens (`fromMenu`) gives focus to the card's cell when it closes, as the code form does.
   */
  function openForm(draft: Draft, which: number | "add" | null, fromMenu = false) {
    if (which === null) {
      if (openItem?.id === draft.id) openItem = null;
      if (unfinished(draft)) dropUnfinished(draft);
      return;
    }
    headerBottom = document.querySelector("[data-shell-header]")?.getBoundingClientRect().bottom ?? 0;
    selected = draft.id;
    openItem = { id: draft.id, which };
    focusAfterForm = fromMenu ? cellId(draft) : null;
  }

  /**
   * Takes away a new article card whose form closed without an address and a title, which it cannot be saved without.
   * Focus goes to the add tile that made it.
   */
  function dropUnfinished(draft: Draft) {
    focusAfterForm = "add-card";
    // On the next tick, once Bits has closed the form: taking the card away while its popover was still closing left
    // the board's placed cards stale, so the next card added did not show (seen in Chromium on the built page).
    void tick().then(() => {
      documents = draftsAfterDelete(documents, draft.id) ?? documents;
      if (selected === draft.id) selected = null;
    });
    void announce(`${cardName(draft.card.kind)} not added.`);
  }

  function takeFocusAfterForm(): string | null {
    const next = focusAfterForm;
    focusAfterForm = null;
    return next;
  }

  /**
   * Gives the card new content, and says so. A change `undo` names (a removed item) is offered back in the save bar,
   * as a deleted card is; one a right-click row made hands focus to `focus` once the menu closes.
   */
  function changeContent(
    draft: Draft,
    content: ItemContent,
    change: { message: string; undo?: string; focus?: string },
  ) {
    const before = change.undo === undefined ? null : $state.snapshot(documents);
    draft.content = content;
    if (before !== null && change.undo !== undefined) {
      undoable = { what: change.message, before, after: JSON.stringify(documents), focus: change.undo };
    }
    if (change.focus !== undefined) focusAfterMenu = change.focus;
    void announce(`${change.message}. Not saved yet.`);
  }

  /** What a card's body needs to edit its items in place (links, buttons, skills, projects, pictures, an article). */
  function itemEditor<C extends ItemContent>(draft: Draft, content: C): ItemEditor<C> {
    const problem = problemOf(draft);
    return {
      id: cellId(draft),
      cell: cellId(draft),
      content,
      active: selected === draft.id,
      open: openItem?.id === draft.id ? openItem.which : null,
      onopen: (which) => openForm(draft, which),
      onchange: (next, change) => changeContent(draft, next, change),
      closeFocus: takeFocusAfterMenu,
      formFocus: takeFocusAfterForm,
      problem:
        problem === undefined
          ? undefined
          : { reason: problem.reason, ...(problem.field === undefined ? {} : { field: problem.field }) },
      padding: itemPadding,
      upload: (file) => addPicture(draft.id, file),
      uploaded: (id) => uploads[id],
    };
  }

  /**
   * The files pictures were added from since the page opened, by draft id: what a draft picture shows in their place.
   * A draft lasts a day on backend, so a page reloaded after that shows the picture by its description only.
   */
  const uploads = $state<Record<string, UploadedFile>>({});

  /** The cards a picture is being added to: their menu's Add picture row waits, as their Add picture tile does. */
  const addingTo = new SvelteSet<string>();

  /**
   * Sends a picture for card `id` to web's own POST /me/images (upload.ts), never to backend, and keeps what it was
   * added from.
   */
  async function addPicture(id: string, file: File): Promise<Uploaded> {
    addingTo.add(id);
    try {
      // A picture from the member's pictures is drafted from its own record, not uploaded again.
      const answer =
        file instanceof LibraryFile
          ? await reusePicture(file, resolve("/(app)/me/pictures/library"))
          : await uploadPicture(file, resolve("/(app)/me/images"));
      if (answer.ok) {
        const { file, name, size, width, height } = answer;
        uploads[answer.draft] = { file, name, size, width, height };
      }
      return answer;
    } finally {
      addingTo.delete(id);
    }
  }
  /** The card a pointer is dragging, and the drafts as they stood when the drag began, to go back to on Escape. */
  let dragging = $state<string | null>(null);
  let beforeDrag: { drafts: Draft[]; latest: Draft[]; kind: Gesture["kind"] } | null = null;

  /**
   * Lays the board out again with `change`, animated by a view transition where the browser has one and motion is
   * welcome (brand names every cell and times the animation); flushSync makes the change inside the transition. The
   * transition runs the change later, so this resolves once the page shows it (its `updateCallbackDone`).
   */
  async function relayout(change: () => void): Promise<void> {
    if (typeof document.startViewTransition !== "function" || prefersReducedMotion.current) {
      change();
      await tick();
    } else await document.startViewTransition(() => flushSync(change)).updateCallbackDone;
  }

  /** Where the card `id` is among `drafts`, as an announcement says it. Cards are numbered in the order they show. */
  function whereIs(id: string, drafts: readonly Draft[]): string {
    const at = shown(drafts).findIndex((each) => each.item.id === id);
    const place = drafts.find((each) => each.id === id)?.layout;
    const where = place ? `: column ${place.x + 1}, row ${place.y + 1}, ${place.w} wide, ${place.h} tall` : "";
    return `now card ${at + 1}${where}`;
  }

  /**
   * Moves or widens the card, and says so; null when that changes nothing, else a promise that resolves once the page
   * shows the change.
   */
  function move(draft: Draft, how: Move): Promise<void> | null {
    const next = draftsAfterMove(documents, draft.id, how);
    if (next === null) return null;
    offerUndo("Card moved", next, draft);
    void announce(`Card ${MOVED[how]}, ${whereIs(draft.id, next)}. Not saved yet.`);
    return relayout(() => (documents = next));
  }

  /** Makes the card one row taller or shorter, and says so; null at its type's limit, as `move`. */
  function resizeRows(draft: Draft, taller: 1 | -1, name: string): Promise<void> | null {
    const next = draftsAfterResize(documents, draft.id, "se", 0, taller);
    if (next === null) return null;
    offerUndo(`${name} resized`, next, draft);
    void announce(`${name} made ${taller > 0 ? "taller" : "shorter"}, ${whereIs(draft.id, next)}. Not saved yet.`);
    return relayout(() => (documents = next));
  }

  /** Gives the card the size its menu chose, and says so, as `move`. */
  function resize(draft: Draft, size: CardSize, name: string): Promise<void> | null {
    const next = draftsAfterSize(documents, draft.id, size);
    if (next === null) return null;
    offerUndo(`${name} resized`, next, draft);
    void announce(`${name} resized, ${whereIs(draft.id, next)}. Not saved yet.`);
    return relayout(() => (documents = next));
  }

  /** Offers Undo in the save bar for a board change that leaves `next`, back to the drafts as they stand now. */
  function offerUndo(what: string, next: Draft[], draft: Draft, before: Draft[] = $state.snapshot(documents)) {
    undoable = { what, before, after: JSON.stringify(next), focus: cellId(draft) };
  }

  /**
   * The cell after the card's on the screen, or the add tile: where focus goes once the card is deleted. The cells are
   * in the order the board shows them (card-board.svelte).
   */
  function nextFocus(draft: Draft): string {
    const cells = [...document.querySelectorAll("[data-board-cell]")].map((cell) => cell.id);
    return cells[cells.indexOf(cellId(draft)) + 1] ?? "add-card";
  }

  /**
   * Deletes the card, which leaves the grid at once, offers Undo in the save bar, and answers the id of the control
   * that takes focus next: the next card, or the add tile.
   */
  function remove(draft: Draft): string {
    const next = nextFocus(draft);
    const before = $state.snapshot(documents);
    const result = draftsAfterDelete(before, draft.id);
    if (result === null) return cellId(draft);
    const what = `${cardName(draft.card.kind)} deleted`;
    undoable = { what, before, after: JSON.stringify(result), focus: cellId(draft) };
    selected = null;
    void announce(`${what}. Not saved yet.`);
    void relayout(() => (documents = result));
    return next;
  }

  /**
   * Puts the drafts back as they stood before the change Undo is for, which no other change has followed, and gives
   * focus to what it brought back.
   */
  async function undo() {
    if (!canUndo || undoable === null) return;
    const { before, focus } = undoable;
    undoable = null;
    await relayout(() => (documents = before));
    const target = document.getElementById(focus);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
    void announce("Restored.");
  }

  const ARROWS: Record<string, { across: number; down: number }> = {
    ArrowLeft: { across: -1, down: 0 },
    ArrowRight: { across: 1, down: 0 },
    ArrowUp: { across: 0, down: -1 },
    ArrowDown: { across: 0, down: 1 },
  };
  const STEPS: Record<string, Move> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
  const SIZE_KEYS =
    "Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Enter Escape Delete Backspace Shift+F10";
  /** The keys a card takes, as aria-keyshortcuts names them: on a tablet or a phone a card moves only up and down. */
  const keysOf = (columns: number) =>
    `Alt+ArrowUp Alt+ArrowDown${columns === COLUMNS ? " Alt+ArrowLeft Alt+ArrowRight" : ""} ${SIZE_KEYS}`;

  /** Brings the card back into view once the page shows where the keyboard moved it. */
  const reveal = (draft: Draft, shownNow: Promise<void>) =>
    void shownNow.then(() => document.getElementById(cellId(draft))?.scrollIntoView({ block: "nearest" }));

  /**
   * A key on a card's cell. Only the cell itself takes the board's keys, never a field or a button inside it, so
   * typing in the words is never a move; Escape inside the card comes back to the cell, and on the cell clears the
   * selection with focus staying.
   */
  function keyOnCell(
    event: KeyboardEvent & { currentTarget: HTMLElement },
    draft: Draft,
    name: string,
    columns: number,
  ) {
    // A drag owns the board until it ends; its own Escape cancels it.
    if (dragging !== null) return;
    const cell = event.currentTarget;
    if (event.key === "Escape") {
      if (event.target === cell) selected = null;
      // The words' editor takes Escape for itself (ProseMirror's selectParentNode), so it is the card's from there too.
      else if (!event.defaultPrevented || (event.target instanceof HTMLElement && event.target.isContentEditable)) {
        event.preventDefault();
        cell.focus();
      }
      return;
    }
    if (event.target !== cell || event.ctrlKey || event.metaKey) return;
    const arrow = ARROWS[event.key];
    const step = STEPS[event.key];
    if (arrow !== undefined && step !== undefined && event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (columns < COLUMNS && arrow.across !== 0) {
        void announce("On a screen this narrow, cards move only up and down.");
      } else {
        const shownNow = move(draft, step);
        if (shownNow === null) void announce("Already at the edge.");
        else reveal(draft, shownNow);
      }
    } else if (arrow !== undefined && event.shiftKey && !event.altKey) {
      event.preventDefault();
      const shownNow =
        arrow.across !== 0
          ? move(draft, arrow.across > 0 ? "wider" : "narrower")
          : resizeRows(draft, arrow.down > 0 ? 1 : -1, name);
      if (shownNow === null) void announce(`${cardName(draft.card.kind)}: that is as far as it goes.`);
      else reveal(draft, shownNow);
    } else if ((event.key === "Delete" || event.key === "Backspace") && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const next = remove(draft);
      void tick().then(() => document.getElementById(next)?.focus());
    } else if (event.key === "Enter" && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      // A text card's words, a code card's form, or the first of a card's items (its add row when it has none).
      if (draft.content === null) words[draft.id]?.focus();
      else if (draft.content.kind === "code") editCode(draft);
      else
        (
          document.getElementById(itemId({ id: cellId(draft) }, 0)) ??
          document.getElementById(itemId({ id: cellId(draft) }, "add"))
        )?.focus();
    }
  }

  // A press anywhere but the board, a menu, a dialog or the save bar lets go of the selected card.
  function deselectOutside(event: PointerEvent) {
    if (selected === null || !(event.target instanceof Element)) return;
    // A press on a card or the add tile keeps it; one in the gaps between cards or an empty cell lets go, as elsewhere.
    if (!keepsSelection(event.target)) selected = null;
  }

  /**
   * Focus leaving the selected card for somewhere that does not keep it (Tab past the board) lets go too. Focus into
   * the card's own words or button stays inside the cell, and its menu is a menu. No `relatedTarget` is the window
   * losing focus or a press on nothing focusable, which the press above decides.
   */
  function deselectOnLeave(event: FocusEvent, draft: Draft) {
    const to = event.relatedTarget;
    if (selected !== draft.id || !(to instanceof Element) || keepsSelection(to)) return;
    selected = null;
  }

  function startDrag(draft: Draft, kind: Gesture["kind"]) {
    const drafts = $state.snapshot(documents);
    beforeDrag = { drafts, latest: drafts, kind };
    dragging = draft.id;
  }

  /**
   * The board as the drag would leave it, drawn while it goes on. A move on a tablet or a phone goes only up and down,
   * and a resize there changes the dragged axis of the desktop size, from its bottom end corner.
   */
  function previewDrag(draft: Draft, gesture: Gesture, columns: number) {
    if (beforeDrag === null) return;
    const start = beforeDrag.drafts;
    const wide = columns === COLUMNS;
    let next: Draft[] | null;
    if (gesture.kind === "move") {
      next = draftsAfterDrag(start, draft.id, wide ? gesture.across : 0, gesture.down);
    } else {
      const wider = gesture.corner.endsWith("w") ? -gesture.across : gesture.across;
      const taller = gesture.corner.startsWith("n") ? -gesture.down : gesture.down;
      next = draftsAfterResize(start, draft.id, wide ? gesture.corner : "se", wider, taller);
    }
    const shownNext = next ?? start.map((each) => ({ ...each }));
    beforeDrag.latest = shownNext;
    if (gesture.kind === "move") void relayout(() => (documents = shownNext));
    else documents = shownNext;
  }

  async function endDrag(draft: Draft, kept: boolean, name: string) {
    const before = beforeDrag;
    beforeDrag = null;
    dragging = null;
    if (before === null) return;
    const what = before.kind === "move" ? "Move" : "Resize";
    // The last preview may still be waiting in its transition, so what the drag leaves is the last one asked for.
    const result = before.latest;
    if (!kept) {
      void announce(`${what} cancelled.`);
      await relayout(() => (documents = before.drafts.map((each) => ({ ...each }))));
    } else {
      const was = before.drafts.find((each) => each.id === draft.id)?.layout ?? null;
      const now = result.find((each) => each.id === draft.id)?.layout ?? null;
      if (!sameLayout(was, now))
        offerUndo(before.kind === "move" ? "Card moved" : `${name} resized`, result, draft, before.drafts);
      void announce(
        sameLayout(was, now)
          ? `${name} stayed where it was.`
          : `Card ${before.kind === "move" ? "moved" : "resized"}, ${whereIs(draft.id, result)}. Not saved yet.`,
      );
      await tick();
    }
    document.getElementById(cellId(draft))?.focus({ preventScroll: true });
  }

  /**
   * While the member edits, a link in a text card goes nowhere: a click, a middle click or a drag of it would leave
   * the page or carry its address away mid-edit. The words' editor draws the links, so the board stops their events,
   * in the capture phase ahead of SvelteKit's link handling, rather than marking each one draggable="false". A links
   * card's links, a contact card's buttons, a projects card's projects and an article's title have no address while the
   * member edits (links-body.svelte, contact-body.svelte, projects-body.svelte, article-body.svelte), and every other card is inert (ProfileCard
   * `editing`), so their links take no events at all.
   */
  function inertLink(event: MouseEvent | DragEvent) {
    if (data.asPublic || !(event.target instanceof Element)) return;
    if (event.target.closest("[data-card-board] a[href]") !== null) event.preventDefault();
  }

  /** "Edit as Markdown" is open, and the id of the card it is for, which Apply rewrites. */
  let editingMarkdown = $state(false);
  let markdownFor: string | null = null;
  let markdownDialog = $state<ReturnType<typeof MarkdownDialog>>();

  function editMarkdown(draft: Draft, from: "words" | "file") {
    markdownFor = draft.id;
    markdownDialog?.show(draft.text, from);
  }

  /** The card the dialog is for, looked up when needed: a reload while it was open may have replaced the drafts. */
  const markdownDraft = () => documents.find((each) => each.id === markdownFor);

  function applyMarkdown(text: string) {
    const draft = markdownDraft();
    if (draft === undefined) return;
    draft.text = text;
    void announce("Text updated from Markdown. Not saved yet.");
  }

  /** Apply gives focus to the card, which now holds the new words; Cancel gives it back to the words. */
  function closeMarkdown(applied: boolean) {
    const draft = markdownDraft();
    markdownFor = null;
    if (draft === undefined) return;
    if (applied) document.getElementById(cellId(draft))?.focus();
    else words[draft.id]?.focus();
  }

  /** A code card's form is open, and the id of the card it is for, which Done rewrites. */
  let editingCode = $state(false);
  let codeFor: string | null = null;
  let codeDialog = $state<ReturnType<typeof CodeDialog>>();

  /** Opens the code card's form on what it holds now, with why the last save refused it while it holds that. */
  function editCode(draft: Draft) {
    if (draft.content?.kind !== "code") return;
    const problem = problemOf(draft);
    codeFor = draft.id;
    selected = draft.id;
    codeDialog?.show(draft.content, problem === undefined ? undefined : { key: problem.field, reason: problem.reason });
  }

  /** The card the code form is for, looked up when needed: a reload while it was open may have replaced the drafts. */
  const codeDraft = () => documents.find((each) => each.id === codeFor);

  function applyCode(content: CodeContent) {
    const draft = codeDraft();
    if (draft !== undefined) changeContent(draft, content, { message: "Code changed" });
  }

  /** The card takes focus back once its form closes, whether or not it changed. */
  function closeCode() {
    const draft = codeDraft();
    codeFor = null;
    if (draft !== undefined) document.getElementById(cellId(draft))?.focus();
  }

  function takeFocusAfterMenu(): string | null {
    const next = focusAfterMenu;
    focusAfterMenu = null;
    return next;
  }

  /**
   * Who sees one saved card, at once rather than at the next save: the card may move between the member's repo and
   * their personal space, and its CID changes with it. A refusal is said and the card stays as it was.
   */
  async function setPrivacy(draft: Draft, level: CardPrivacy | null, name: string) {
    const body = new FormData();
    body.append("cid", draft.cid);
    body.append("visibility", level ?? "");
    const response = await fetch(resolve("/(app)/me/cards/[rkey]/visibility", { rkey: draft.rkey }), {
      method: "POST",
      body,
      redirect: "manual",
    }).catch(() => null);
    const label = PRIVACY_NAMES.find(([value]) => value === level)?.[1] ?? "";
    const card = response?.ok
      ? ((await response.json().catch(() => null)) as { cid: string; visibility?: CardPrivacy } | null)
      : null;
    if (card !== null) {
      draft.cid = card.cid;
      draft.visibility = card.visibility ?? null;
      void announce(
        level === null ? `${name} follows the page. Saved.` : `${name}: seen by ${label.toLowerCase()}. Saved.`,
      );
      return;
    }
    const code =
      response === null || response.ok
        ? ""
        : response.type === "opaqueredirect"
          ? "login.session_ended"
          : (await response.text().catch(() => "")).trim();
    // The sign-in predates the space permission (adapters/atproto/oauth/scopes.ts SPACE_SCOPE).
    if (code === "profile.sign_in_again") {
      void announce("Private cards need a fresh sign-in. Sign in again, then choose who sees it.");
      return;
    }
    void announce(messageOf(isErrorCode(code) ? code : "profile.pds_unavailable"));
  }

  /** A card as its menus see it: the cell's right-click menu and its More button show the same rows. */
  function actionsOf({ item: draft, index, place, columns }: Shown<Draft>): CardActions {
    const name = nameAt(index);
    return {
      rules: rulesOf(draft),
      size: place,
      surface: draft.surface,
      across: columns === COLUMNS,
      canMove: (how: Move) => draftsAfterMove(documents, draft.id, how) !== null,
      words: words[draft.id] ?? null,
      onmove: (how: Move) => {
        const shownNow = move(draft, how);
        if (shownNow === null) return;
        focusAfterMenu = cellId(draft);
        reveal(draft, shownNow);
      },
      onsize: (size: CardSize) => {
        const shownNow = resize(draft, size, name);
        if (shownNow !== null) reveal(draft, shownNow);
      },
      onsurface: (surface: Surface) => {
        draft.surface = surface;
        void announce(`${name} style ${SURFACE_NAMES[surface]}. Not saved yet.`);
      },
      ondelete: () => (focusAfterMenu = remove(draft)),
      ...(draft.rkey === ""
        ? {}
        : {
            privacy: {
              level: draft.visibility ?? null,
              page: data.pageLevel,
              disabled: changed.some((entry) => entry.id === draft.id),
              onprivacy: (level: CardPrivacy | null) => void setPrivacy(draft, level, name),
            },
          }),
      // Only a text card has words to open as Markdown.
      ...(draft.card.kind === "text" ? { onmarkdown: (from: "words" | "file") => editMarkdown(draft, from) } : {}),
      ...contentActions(draft),
      onnote: (message: string) => void announce(message),
      cell: cellId(draft),
      closeFocus: takeFocusAfterMenu,
    };
  }
  /**
   * A card's menu rows for what it holds: "Edit code…" or "Edit article…" for a card with one form, else its items'.
   */
  function contentActions(draft: Draft): Pick<CardActions, "items" | "edit"> {
    const { content } = draft;
    if (content === null) return {};
    if (content.kind === "code") return { edit: { label: "Edit code…", onedit: () => editCode(draft) } };
    if (content.kind === "article") return { edit: { label: "Edit article…", onedit: () => openForm(draft, 0, true) } };
    return { items: itemsActions(draft, content) };
  }

  /**
   * A card's menu rows for its items: add one (a link, a button, a skill, a project), and how a links, projects or
   * pictures card shows them. A card that has as many as it can take keeps the row, disabled.
   */
  function itemsActions(draft: Draft, content: Exclude<ItemContent, CodeContent | ArticleContent>): ItemsActions {
    const add = (label: string, canAdd: boolean) => ({ label, canAdd, onadd: () => openForm(draft, "add", true) });
    switch (content.kind) {
      case "contact":
        return { add: add("Add button", content.buttons.length < CONTACT_LIMITS.buttons) };
      case "skills":
        return { add: add("Add skill", content.items.length < SKILLS_LIMITS.items) };
      case "projects":
        return {
          add: add("Add project", content.items.length < PROJECTS_LIMITS.items),
          show: showChoices(PROJECTS_SHOW_OPTIONS, content.show ?? "full", (show) =>
            changeContent(draft, withProjectsShow(content, show), {
              message: `Projects shown ${show === "full" ? "with descriptions" : "as titles only"}`,
            }),
          ),
        };
      case "pictures":
        // Its add row clicks the card's file field in the row's own select handler, so the browser still counts the
        // member's action and opens the chooser (pictures-body.svelte); the file goes to web's POST /me/images.
        return {
          add: {
            label: "Add picture",
            canAdd: content.images.length < PICTURES_LIMITS.images && !addingTo.has(draft.id),
            onadd: () => {
              selected = draft.id;
              document.getElementById(pictureFileId({ id: cellId(draft) }))?.click();
            },
          },
          show: showChoices(PICTURES_SHOW_OPTIONS, content.show ?? "carousel", (show) =>
            changeContent(draft, withPicturesShow(content, show), {
              message: `Pictures shown as ${show === "one" ? "one picture" : `a ${show}`}`,
            }),
          ),
        };
      case "links":
        return {
          add: add("Add link", content.items.length < LINKS_LIMITS.items),
          show: showChoices(LINKS_SHOW_OPTIONS, content.show ?? "list", (show) =>
            changeContent(draft, withShow(content, show), {
              message: `Links shown as ${show === "list" ? "a list" : "icons"}`,
            }),
          ),
        };
    }
  }

  /** The cell's right-click menu, Shift+F10 and the menu key included, as an attachment spread with its attributes. */
  const cellMenu = createAttachmentKey();
</script>

<svelte:head>
  <title>{data.name === "" ? "Your page" : data.asPublic ? `${data.name}, public view` : data.name} · Unset</title>
</svelte:head>

{#if data.profile === null}
  <p>{data.error}</p>
  {#if data.asPublic && page.params.actor !== undefined}
    <p><a href={resolve("/(app)/me/@[actor=actor]", { actor: page.params.actor })}>Back to editing</a></p>
  {/if}
{:else}
  <!-- Whose page this is: a card draws only this member's own library images (library-image.ts). -->
  {@const owner = data.profile.did}
  <form method="POST" action="?/save" class="flex flex-col gap-4" bind:this={saveForm} use:enhance={save}>
    {#if data.error}<p>{data.error}</p>{/if}
    <ProfileHeader
      name={data.name}
      handle={data.profile.handle}
      did={data.profile.did}
      description={data.profile.description}
      avatar={data.profile.avatar}
      editHref={data.asPublic ? undefined : "/settings/profile"}
      previewing={data.asPublic}
      ownPage={page.params.actor}
      origin={page.url.origin}
      shared={data.pageLevel === "public"}
      previewAs={PREVIEWS.map(([audience, label]) => ({
        label,
        audience,
        current: data.previewAs === audience,
      }))}
    />
    {#if data.asPublic}
      {#if data.restricted}
        <p role="status">Your page is for {levelName(data.pageLevel).toLowerCase()}, so this audience sees no cards.</p>
      {/if}
      {#if data.publicCards.length > 0}
        <CardBoard placed={publicPlaced} rulesOf={publicRules} keyOf={(_: unknown, index: number) => index}>
          {#snippet cell({ item, position, count, place }: Shown<PublicCard>)}
            <ProfileCard card={item} label="{cardName(item.kind)}, {position + 1} of {count}" size={place} {owner} />
          {/snippet}
        </CardBoard>
        <p id={NEW_TAB_NOTE} class="sr-only">Opens in a new tab.</p>
      {:else}
        <p>No cards are visible to this audience.</p>
      {/if}
    {:else}
      {#each changed as entry (entry.id)}
        <input type="hidden" name="op" value={opOf(entry)} />
        <input type="hidden" name="rkey" value={entry.rkey} />
        <input type="hidden" name="cid" value={entry.cid} />
        <input type="hidden" name="text" value={"text" in entry ? entry.text : ""} />
        <input type="hidden" name="layout" value={"layout" in entry && entry.layout ? layoutField(entry.layout) : ""} />
        <input type="hidden" name="surface" value={"surface" in entry ? (entry.surface ?? "") : ""} />
        <input type="hidden" name="content" value={"content" in entry ? JSON.stringify(entry.content) : ""} />
      {/each}
      <p class="sr-only" role="status">{announcement}</p>
      <p class="sr-only" role="status">{noticeText}</p>
      <CardBoard
        {placed}
        {rulesOf}
        keyOf={(draft: Draft) => draft.id}
        editing
        help="Select a card, then press Alt and an arrow to move it, Shift and an arrow to resize it, Enter to write in a text card, edit a code card or reach a card's links, buttons, skills, projects, pictures or article title, and Escape to come back, or Delete to delete it. Shift F10 or its actions button opens its menu. Press N to add a card, Control or Command Z to undo, and question mark for every shortcut."
        labelOf={({ item, position, count, place }: Shown<Draft>) =>
          `${cardName(item.card.kind)}, ${position + 1} of ${count}, ${place.w} wide, ${place.h} tall${problemOf(item) === undefined ? "" : ", not saved"}`}
        attributesOf={(entry: Shown<Draft>) => {
          const { item: draft, index, columns } = entry;
          return {
            id: cellId(draft),
            "data-selected": selected === draft.id || undefined,
            "data-dragging": dragging === draft.id || undefined,
            "data-new": fresh === draft.id || undefined,
            // Brand's rise-in is shown once: the next render of the cell is an ordinary one.
            onanimationend: () => {
              if (fresh === draft.id) fresh = null;
            },
            "aria-keyshortcuts": keysOf(columns),
            onfocusin: () => (selected = draft.id),
            onfocusout: (event: FocusEvent) => deselectOnLeave(event, draft),
            onclick: () => (selected = draft.id),
            // A right-click selects the card before the site's menu opens on it with the card's rows.
            oncontextmenu: () => (selected = draft.id),
            [cellMenu]: contextActions((target) => cardContribution(actionsOf(entry), target)),
            onkeydown: (event: KeyboardEvent & { currentTarget: HTMLElement }) =>
              keyOnCell(event, draft, nameAt(index), columns),
          };
        }}
      >
        {#snippet cell(entry: Shown<Draft>)}
          {@const { item: draft, index, columns, place } = entry}
          {@const card = draft.card}
          {@const name = nameAt(index)}
          {@const actions = actionsOf(entry)}
          {#if selected === draft.id}
            <BoardHandles
              onstart={(kind: Gesture["kind"]) => startDrag(draft, kind)}
              ondrag={(gesture: Gesture) => previewDrag(draft, gesture, columns)}
              onend={(kept: boolean) => void endDrag(draft, kept, name)}
            />
          {/if}
          {#if draft.visibility != null && draft.visibility !== data.pageLevel}
            <!-- A card seen by other people than its page says so where the member sees it. -->
            <Badge variant="secondary" class="absolute end-2 top-2 z-10" data-card-audience
              >{levelName(draft.visibility)}</Badge
            >
          {/if}
          <CardMenu label={name} groups={cardGroups(actions)} cell={actions.cell} afterClose={actions.closeFocus}>
            {#if card.kind === "text"}
              <TextCard
                bind:value={draft.text}
                bind:actions={() => words[draft.id] ?? null, (value) => (words[draft.id] = value)}
                surface={draft.surface}
                label={name}
                placeholder="Write…"
              />
            {:else if card.kind === "unknown"}
              <!-- Another app's card, or one that breaks Unset's rules: the editor can only move, size or delete it. -->
              <Card.Root data-surface={draft.surface}>
                <Empty.Root>
                  <Empty.Header>
                    <Empty.Media variant="icon"><Icon name="apps" /></Empty.Media>
                    <Empty.Title>{cardName(card.kind)}</Empty.Title>
                    <Empty.Description>Unset can't show it. You can move, resize or delete it here.</Empty.Description>
                  </Empty.Header>
                </Empty.Root>
              </Card.Root>
            {:else if card.kind === "links" && draft.content?.kind === "links"}
              <!-- Its links open their forms here, so it is not inert. -->
              <Card.Root data-surface={draft.surface}>
                <LinksBody
                  card={{ ...card, ...draft.content }}
                  label={name}
                  size={place}
                  editor={itemEditor(draft, draft.content)}
                />
              </Card.Root>
            {:else if card.kind === "contact" && draft.content?.kind === "contact"}
              <!-- Its buttons open their forms here, so it is not inert. -->
              <Card.Root data-surface={draft.surface}>
                <ContactBody
                  card={{ ...card, ...draft.content }}
                  label={name}
                  size={place}
                  editor={itemEditor(draft, draft.content)}
                />
              </Card.Root>
            {:else if card.kind === "skills" && draft.content?.kind === "skills"}
              <!-- Its skills open their forms here, so it is not inert. -->
              <Card.Root data-surface={draft.surface}>
                <SkillsBody
                  card={{ ...card, ...draft.content }}
                  label={name}
                  size={place}
                  editor={itemEditor(draft, draft.content)}
                />
              </Card.Root>
            {:else if card.kind === "projects" && draft.content?.kind === "projects"}
              <!-- Its projects open their forms here, so it is not inert. -->
              <Card.Root data-surface={draft.surface}>
                <ProjectsBody
                  card={{ ...card, ...draft.content }}
                  label={name}
                  {owner}
                  editor={itemEditor(draft, draft.content)}
                />
              </Card.Root>
            {:else if card.kind === "pictures" && draft.content?.kind === "pictures"}
              <!-- Its pictures open their forms here, so it is not inert. It runs to its edge, as ProfileCard draws it. -->
              <Card.Root data-surface={draft.surface} data-bleed>
                <PicturesBody
                  card={{ ...card, ...draft.content }}
                  label={name}
                  {owner}
                  size={place}
                  editor={itemEditor(draft, draft.content)}
                />
              </Card.Root>
            {:else if card.kind === "article" && draft.content?.kind === "article"}
              <!-- Its title opens its form here, so it is not inert. -->
              <Card.Root data-surface={draft.surface}>
                <ArticleBody
                  card={{ ...card, ...draft.content }}
                  label={name}
                  {owner}
                  editor={itemEditor(draft, draft.content)}
                />
              </Card.Root>
            {:else if card.kind === "code" && draft.content?.kind === "code"}
              <!-- Drawn as it stands now, inert: its form opens from its menu or Enter on its cell (CodeDialog). -->
              <ProfileCard
                card={{ ...card, ...draft.content }}
                label={name}
                size={place}
                {owner}
                surface={draft.surface}
                editing
              />
            {:else}
              <!-- Drawn as the public page draws it, inert, until its items can be edited here. -->
              <ProfileCard {card} label={name} size={place} {owner} surface={draft.surface} editing />
            {/if}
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
            onclick={() => (adding = true)}
          >
            <Icon name="add" size={16} />
            Add a card
            <Kbd aria-hidden="true">N</Kbd>
          </button>
        {/snippet}
      </CardBoard>
    {/if}
    {#if showNotice}
      <!-- Room at the page's end, so the last row of cards and their handles scroll clear of the bar. -->
      <div aria-hidden="true" class="h-(--save-bar-space)"></div>
      <!-- A bar that floats at the bottom of the window, so it is in view wherever the member is on the page. It
           slides in (tw-animate-css 1.4.0 animate-in and slide-in-from-bottom), and appears at once when motion is
           unwelcome (Tailwind's motion-reduce variant, prefers-reduced-motion: reduce). -->
      <div
        id="save-bar"
        class="fixed inset-x-0 bottom-5 z-10 mx-auto w-[min(36rem,calc(100vw-1.5rem))] animate-in duration-250 slide-in-from-bottom motion-reduce:animate-none"
        bind:offsetHeight={barHeight}
      >
        {#if tooLarge || sessionEnded || signInAgain || saveIncomplete || failure !== ""}
          <Alert.Root id="save-notice" tabindex={-1} data-tone="danger" data-elevated>
            <Alert.Title>{saveIncomplete ? "Save incomplete" : "Not saved"}</Alert.Title>
            <Alert.Description>
              {#if tooLarge}
                That is too large to save at once. Shorten a card, then save again. Your words are still here.
              {:else if sessionEnded}
                That sign-in ended. <a href={resolve("/login")}>Sign in</a> again. Your words are still here.
              {:else if signInAgain}
                Your sign-in is from before pictures could be added. <a href={resolve("/login")}>Sign in</a> again, then save.
              {:else if saveIncomplete}
                Some changes may already be saved. Retry to finish saving and update who can see your cards. Your
                unsaved changes are still here.
              {:else}
                {failure}
              {/if}
            </Alert.Description>
            <Alert.Action>
              <!-- A card deleted after the failure can still come back. -->
              {#if canUndo}
                <IconButton
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  icon="tabler:arrow-back-up"
                  label="Undo"
                  onclick={undo}
                />
              {/if}
              <IconButton
                type="button"
                variant="outline"
                size="icon-xs"
                icon="delete"
                label="Discard changes"
                onclick={() => (confirmingDiscard = true)}
              />
              {@render saveButton((changed.length === 0 && !saveIncomplete) || saving !== null)}
            </Alert.Action>
          </Alert.Root>
        {:else if unsaved || canUndo}
          <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="warning" data-elevated>
            <Alert.Title>{canUndo && undoable !== null ? undoable.what : "Unsaved changes"}</Alert.Title>
            <Alert.Description>
              {#if unwritten.length > 0}
                <ul>
                  {#each unwritten as line (line)}<li>{line}</li>{/each}
                </ul>
                Your changes are still here.
              {:else if unsaved}
                Your page has changes to save.
              {:else}
                Nothing to save.
              {/if}
            </Alert.Description>
            <Alert.Action>
              {#if canUndo}
                <IconButton
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  icon="tabler:arrow-back-up"
                  label="Undo"
                  onclick={undo}
                />
              {/if}
              {#if unsaved}
                <IconButton
                  type="button"
                  variant="outline"
                  size="icon-xs"
                  icon="delete"
                  label="Discard changes"
                  onclick={() => (confirmingDiscard = true)}
                />
                {@render saveButton(saving !== null)}
              {/if}
            </Alert.Action>
          </Alert.Root>
        {:else if dirty}
          <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="info" data-elevated>
            <Alert.Title>Nothing to save</Alert.Title>
            <Alert.Description>An empty card isn't saved, and emptying a card doesn't remove it.</Alert.Description>
            <Alert.Action>
              <IconButton
                type="button"
                variant="outline"
                size="icon-xs"
                icon="delete"
                label="Discard changes"
                onclick={discard}
              />
            </Alert.Action>
          </Alert.Root>
        {:else if saved}
          <Alert.Root id="save-notice" tabindex={-1} role="group" data-tone="success" data-elevated>
            <Alert.Title>Saved</Alert.Title>
            <Alert.Description
              >Your page is live at <a href={resolve("/(app)/@[actor=actor]", { actor: owner })}
                >{page.url.host}/@{page.params.actor}</a
              >.</Alert.Description
            >
          </Alert.Root>
        {/if}
      </div>
    {/if}
  </form>
{/if}

{#snippet kindRow(kind: Kind)}
  {@const { icon, name, description } = CARD_KINDS[kind]}
  <Icon name={icon} />
  <span class="flex min-w-0 flex-col">
    <span class="font-semibold">{name}</span>
    <span class="truncate text-sm font-normal text-muted-foreground">{description}</span>
  </span>
{/snippet}

{#snippet saveButton(disabled: boolean)}
  <Button type="submit" size="xs" {disabled} aria-keyshortcuts="Control+S Meta+S"
    >{saveIncomplete ? "Retry" : "Save"} <Kbd aria-hidden="true">{saveKeys}</Kbd></Button
  >
{/snippet}

<svelte:document onpointerdown={deselectOutside} />
<svelte:window
  onfocusin={revealFocus}
  onclickcapture={inertLink}
  onauxclickcapture={inertLink}
  ondragstartcapture={inertLink}
  onkeydown={(event) => {
    saveShortcut(event);
    addShortcut(event);
    deleteShortcut(event);
    undoShortcut(event);
  }}
/>

<Dialog.Root bind:open={adding}>
  <Dialog.Content onCloseAutoFocus={focusAdded}>
    <Dialog.Header>
      <Dialog.Title>Add a card</Dialog.Title>
      <Dialog.Description>
        Pick a type. It appears on your page as a draft; change its size and style there, then save.
      </Dialog.Description>
    </Dialog.Header>
    <!-- Brand has no list-row recipe, so each kind is a ghost Button laid out as a row: icon, name, description. -->
    <div class="grid gap-1">
      {#each KIND_ORDER as kind (kind)}
        <Button
          type="button"
          variant="ghost"
          class="h-auto justify-start gap-3 py-2 text-left"
          onclick={() => addCard(kind)}
        >
          {@render kindRow(kind)}
        </Button>
      {/each}
    </div>
  </Dialog.Content>
</Dialog.Root>

<MarkdownDialog
  bind:this={markdownDialog}
  bind:open={editingMarkdown}
  refusal={cardTextRefusal}
  maxCharacters={MAX_TEXT_GRAPHEMES}
  onapply={applyMarkdown}
  onclose={closeMarkdown}
/>

<CodeDialog bind:this={codeDialog} bind:open={editingCode} onapply={applyCode} onclose={closeCode} />

<AlertDialog.Root bind:open={confirmingDiscard}>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Discard your changes?</AlertDialog.Title>
      <AlertDialog.Description>Your page goes back to how it was when you opened it.</AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep editing</AlertDialog.Cancel>
      <AlertDialog.Action variant="destructive" onclick={discard}>Discard</AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
