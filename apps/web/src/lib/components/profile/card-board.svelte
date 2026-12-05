<!--
  A page's card board (brand's "Card board" recipe): five columns on a desktop, three on a tablet and two on a phone,
  by the board's own width. `placed` is where `arrange` (#lib/card-board/layout.ts) puts each card on the desktop; the
  read-only desktop, tablet and phone packings come from #lib/card-board/packing.ts. Hidden cards leave no reserved cells. Every cell carries the classes for all three
  (#lib/card-board/placement.ts), so the server's page is placed right at any width before any script runs.

  The cells are written in the order the board shows them, so Tab and a screen reader follow the screen: the desktop's
  display order on the server, and once the page runs, the order of the packing brand's --board-columns names. Svelte's
  `bind:clientWidth` (a ResizeObserver) says when the board's width changes; the columns are read back from brand's
  custom property then, so the widths stay brand's. A card that holds focus keeps it when the cells reorder.
-->
<script lang="ts" generics="T">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { CardRules } from "@unset-sh/card-grid";
  import { COLUMNS, inDisplayOrder, type Placed, type Shown } from "#lib/card-board/layout.ts";
  import { pack } from "#lib/card-board/packing.ts";
  import { cellClasses } from "#lib/card-board/placement.ts";
  import BoardCell from "./board-cell.svelte";

  let {
    placed,
    rulesOf,
    keyOf,
    editing = false,
    help,
    labelOf,
    attributesOf,
    cell,
    add,
  }: {
    /** Every card at its desktop place, as `arrange` returns them. */
    placed: readonly Placed<T>[];
    rulesOf: (item: T) => CardRules;
    /** A cell's key: `index` is its card's place in `placed`. */
    keyOf: (item: T, index: number) => string | number;
    /** The owner's editor: brand draws the editing states, and each cell takes focus and names itself. */
    editing?: boolean;
    /** What a screen reader says about the board as a whole, in the editor. */
    help?: string;
    /** A cell's name in the editor ("Text card, 3 of 7, 2 wide, 2 tall"). */
    labelOf?: (shown: Shown<T>) => string;
    /** What else the editor puts on a cell: its id, selection state, keys and events. */
    attributesOf?: (shown: Shown<T>) => HTMLAttributes<HTMLElement>;
    cell: Snippet<[Shown<T>]>;
    /** The add tile, last on the board in a row of its own, given the classes that place it there. */
    add?: Snippet<[string]>;
  } = $props();

  const helpId = $props.id();
  const ordered = $derived(inDisplayOrder(placed));
  const desktop = $derived(editing ? ordered : pack(ordered, COLUMNS, rulesOf));
  const tablet = $derived(pack(ordered, 3, rulesOf));
  const phone = $derived(pack(ordered, 2, rulesOf));
  /** Each card's classes, by its place in `placed`. */
  const classes = $derived.by(() => {
    const tabletAt = new Map(tablet.map(({ index, place }) => [index, place]));
    const phoneAt = new Map(phone.map(({ index, place }) => [index, place]));
    return new Map(
      desktop.map(({ index, place }) => [
        index,
        cellClasses(place, tabletAt.get(index) ?? place, phoneAt.get(index) ?? place),
      ]),
    );
  });

  /** The first row below every card on a board. */
  const below = (cards: readonly Placed<T>[]) => Math.max(0, ...cards.map(({ place }) => place.y + place.h));
  // Two cells wide and one tall: the whole row on a phone.
  const addClasses = $derived(
    cellClasses(
      { x: 0, y: below(desktop), w: 2, h: 1 },
      { x: 0, y: below(tablet), w: 2, h: 1 },
      { x: 0, y: below(phone), w: 2, h: 1 },
    ),
  );

  let cells = $state<HTMLElement>();
  /** The board's width, unknown on the server and until the first measure. */
  let width = $state<number>();
  const columns = $derived.by(() => {
    if (width === undefined || cells === undefined) return COLUMNS;
    const named = Number(getComputedStyle(cells).getPropertyValue("--board-columns"));
    return named === 3 || named === 2 ? named : COLUMNS;
  });
  const shown = $derived(columns === 3 ? tablet : columns === 2 ? phone : desktop);

  // Moving a node that holds focus drops it, so the cell (or the control inside it) that had focus takes it back.
  let focused: HTMLElement | null = null;
  $effect.pre(() => {
    void shown;
    const active = document.activeElement;
    focused = active instanceof HTMLElement && cells?.contains(active) ? active : null;
  });
  $effect(() => {
    void shown;
    if (focused !== null && focused.isConnected && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
    focused = null;
  });
</script>

<div
  data-card-board
  data-editing={editing || undefined}
  role="region"
  aria-label="Cards"
  aria-describedby={help === undefined ? undefined : helpId}
  bind:clientWidth={width}
>
  {#if help !== undefined}<p id={helpId} class="sr-only">{help}</p>{/if}
  <div data-board-cells bind:this={cells}>
    {#each shown as { item, index, place }, position (keyOf(item, index))}
      {@const entry = { item, index, place, position, count: shown.length, columns }}
      <BoardCell
        class={classes.get(index)}
        tabindex={editing ? 0 : undefined}
        aria-label={editing ? labelOf?.(entry) : undefined}
        {...attributesOf?.(entry)}
      >
        {@render cell(entry)}
      </BoardCell>
    {/each}
    {@render add?.(addClasses)}
  </div>
</div>
