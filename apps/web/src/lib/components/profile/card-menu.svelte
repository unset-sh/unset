<!--
  A card's actions: one set of rows, shown by a dropdown on the card's visible "More" button, which keyboard and touch
  reach, and by the site's right-click menu (components/shell/context-menu.svelte) for a right-click anywhere on the
  card's frame. The card hands the shell its rows with `contextActions` (#lib/shell/context-menu.ts); Bits UI owns the
  dropdown's keyboard, focus and ARIA (bits-ui 2.20.6 DropdownMenu). The rows: moving the card on the page's grid, its
  surface as a radio group, and Delete. The page decides what each one does.

  Inside the words the menu opens with the words' own rows first: cut, copy, paste, select all, and the block types
  (what the editor offers is `words`, from ui/markdown-body). A page cannot offer spelling suggestions, so the menu's
  hint says Shift + right-click keeps the browser's own.
-->
<script lang="ts">
  import { type Snippet, tick } from "svelte";
  import { isSurface, type Surface, SURFACES } from "#lib/card-surface.ts";
  import { Icon, type IconName } from "#lib/components/icon/index.js";
  import ActionRows from "#lib/components/shell/action-rows.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import { BLOCKS, type WordsActions } from "#lib/components/ui/markdown-body/index.ts";
  import type { Move } from "#lib/card-board/layout.ts";
  import { type ContextAction, type ContextGroup, type Contribution, contextActions } from "#lib/shell/context-menu.ts";

  let {
    label,
    surface = $bindable(),
    across,
    canMove,
    onmove,
    ondelete,
    onsurface,
    onclosefocus,
    onnote,
    moreId,
    words = null,
    children,
  }: {
    /** The card's name, as the More button announces it ("Card 2 actions"). */
    label: string;
    surface: Surface;
    /**
     * Whether the board shows the desktop's five columns, where a card has a column and a width. A tablet or a phone
     * packs the cards in order (#lib/card-board/packing.ts), where only up and down change anything.
     */
    across: boolean;
    /** Whether `move` changes the grid, read when a menu opens. */
    canMove: (move: Move) => boolean;
    onmove: (move: Move) => void;
    ondelete: () => void;
    /** After the surface changes, with its name. */
    onsurface: (name: string) => void;
    /**
     * The id of the control focus goes to when a menu closes, or null for Bits UI's own choice (the menu's trigger). A
     * row that moves or removes the card names the control that holds focus next, once the page has redrawn.
     */
    onclosefocus: () => string | null;
    /** Says something to assistive technology, when the browser refuses a clipboard action. */
    onnote: (message: string) => void;
    /** The More button's id. */
    moreId: string;
    /** What the editor inside the card can do to its words; null until it exists. */
    words?: WordsActions | null;
    children: Snippet;
  } = $props();

  const MOVES: readonly { move: Move; label: string; icon: IconName; across?: true }[] = [
    { move: "left", label: "Move left", icon: "tabler:arrow-left", across: true },
    { move: "right", label: "Move right", icon: "tabler:arrow-right", across: true },
    { move: "up", label: "Move up", icon: "tabler:arrow-up" },
    { move: "down", label: "Move down", icon: "tabler:arrow-down" },
    { move: "wider", label: "Wider", icon: "tabler:maximize", across: true },
    { move: "narrower", label: "Narrower", icon: "tabler:minimize", across: true },
  ];
  const NAMES: Record<Surface, string> = { filled: "Filled", outlined: "Outlined", plain: "Plain" };

  function cardGroups(): ContextGroup[] {
    return [
      {
        // A move that can never work at this width is left out; one that cannot work from here stays, disabled.
        actions: MOVES.filter(({ across: sideways }) => !sideways || across).map(({ move, label: name, icon }) => ({
          label: name,
          icon,
          disabled: !canMove(move),
          onSelect: () => onmove(move),
        })),
      },
      {
        heading: "Style",
        actions: SURFACES.map((value) => ({
          label: NAMES[value],
          checked: value === surface,
          onSelect: () => {
            if (!isSurface(value) || value === surface) return;
            surface = value;
            onsurface(NAMES[value]);
          },
        })),
      },
      { actions: [{ label: "Delete", icon: "delete", destructive: true, onSelect: ondelete }] },
    ];
  }

  /** A clipboard row that, when the browser refuses, tells assistive technology what to do instead. */
  const clipboard = (action: "cut" | "copy" | "paste", live: WordsActions) => async () => {
    if (!(await live[action]())) onnote("The browser did not allow that. Use the keyboard shortcut instead.");
  };

  function wordsGroups(live: WordsActions): ContextGroup[] {
    const selected = live.hasSelection();
    return [
      {
        actions: [
          { label: "Cut", disabled: !selected, onSelect: clipboard("cut", live) },
          { label: "Copy", disabled: !selected, onSelect: clipboard("copy", live) },
          { label: "Paste", onSelect: clipboard("paste", live) },
          { label: "Select all", onSelect: () => live.selectAll() },
        ],
      },
      {
        heading: "Turn into",
        actions: BLOCKS.map(({ kind, label: name }) => ({ label: name, onSelect: () => live.block(kind) })),
      },
    ];
  }

  /** What a right-click on the card offers the shell: the words' rows first, when the click was in the words. */
  const provide = (target: Element): Contribution => {
    const inWords = words !== null && target.closest('[contenteditable="true"]') !== null;
    return {
      groups: [...(inWords ? wordsGroups(words) : []), ...cardGroups()],
      closeFocus: onclosefocus,
      hint: inWords ? "Shift + right-click for the browser's menu, with spelling suggestions." : undefined,
    };
  };

  const run = (action: ContextAction) => void action.onSelect();

  function closeFocus(event: Event) {
    const next = onclosefocus();
    if (next === null) return;
    event.preventDefault();
    void tick().then(() => document.getElementById(next)?.focus());
  }
</script>

<!-- The More button sits over the card's top end corner, so the card's content keeps clear of it. -->
<div {@attach contextActions(provide)} class="relative flex min-w-0 flex-1 flex-col [&_[data-slot=card-content]]:pe-12">
  {@render children()}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          id={moreId}
          type="button"
          variant="ghost"
          size="icon-sm"
          class="absolute end-2 top-2"
          aria-label="{label} actions"
        >
          <Icon name="more" size={16} />
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content class="w-56" align="end" collisionPadding={8} onCloseAutoFocus={closeFocus}>
      <ActionRows Menu={DropdownMenu} groups={cardGroups()} {run} />
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</div>
