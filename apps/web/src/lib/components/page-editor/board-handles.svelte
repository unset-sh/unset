<!--
  The pointer's way to move and resize the selected card on the editor's board: brand's resize corners and move edges,
  with the "Drag to move" grip. Hidden from assistive technology; Alt and Shift with the arrows and the card's menu do the
  same by keyboard (WCAG 2.5.7). A press captures the pointer and becomes a drag after THRESHOLD pixels; `ondrag` reports
  the cells moved (#lib/card-board/drag.ts). Escape or a lost pointer gives the change back.
-->
<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { on } from "svelte/events";
  import { cellPitch, type Gesture, pastThreshold, snapped } from "#lib/card-board/drag.ts";
  import type { Corner } from "#lib/card-board/layout.ts";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";

  let {
    onstart,
    ondrag,
    onend,
  }: {
    /** A press has become a drag of this kind. */
    onstart: (kind: Gesture["kind"]) => void;
    /** The drag has crossed into another cell. */
    ondrag: (gesture: Gesture) => void;
    /** The drag is over: `kept` on a release, not on Escape or a cancelled pointer. */
    onend: (kept: boolean) => void;
  } = $props();

  const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];
  const SIDES = ["top", "right", "bottom", "left"] as const;

  /** Makes a press on the node a drag that moves the card, or resizes it from `corner`. */
  function drag(corner?: Corner): Attachment<HTMLElement> {
    return (node) => {
      let stop: ((kept: boolean) => void) | null = null;

      function begin(press: PointerEvent) {
        const board = node.closest<HTMLElement>("[data-board-cells]");
        if (press.button !== 0 || !press.isPrimary || board === null || stop !== null) return;
        press.preventDefault();
        node.setPointerCapture(press.pointerId);
        const style = getComputedStyle(board);
        const columns = Number(style.getPropertyValue("--board-columns")) || 1;
        const pitch = cellPitch(
          board.clientWidth,
          columns,
          Number.parseFloat(style.columnGap) || 0,
          Number.parseFloat(style.rowGap) || 0,
        );
        let started = false;
        let last = { across: 0, down: 0 };
        const ours = (event: PointerEvent) => event.pointerId === press.pointerId;

        const offs = [
          on(window, "pointermove", (event) => {
            if (!ours(event)) return;
            const dx = event.clientX - press.clientX;
            const dy = event.clientY - press.clientY;
            if (!started) {
              if (!pastThreshold(dx, dy)) return;
              started = true;
              onstart(corner === undefined ? "move" : "resize");
            }
            const across = snapped(dx, pitch.x);
            const down = snapped(dy, pitch.y);
            if (across === last.across && down === last.down) return;
            last = { across, down };
            ondrag(corner === undefined ? { kind: "move", across, down } : { kind: "resize", corner, across, down });
          }),
          on(window, "pointerup", (event) => {
            if (ours(event)) stop?.(true);
          }),
          on(window, "pointercancel", (event) => {
            if (ours(event)) stop?.(false);
          }),
          on(window, "blur", () => stop?.(false)),
          on(node, "lostpointercapture", () => {
            try {
              // Throws when the pointer is no longer down.
              node.setPointerCapture(press.pointerId);
            } catch {
              stop?.(false);
            }
          }),
          on(
            window,
            "keydown",
            (event) => {
              if (event.key !== "Escape") return;
              // Escape here cancels the drag only; the cell's own Escape would also clear the selection.
              event.preventDefault();
              event.stopPropagation();
              stop?.(false);
            },
            { capture: true },
          ),
        ];
        stop = (kept) => {
          for (const off of offs) off();
          stop = null;
          if (node.hasPointerCapture(press.pointerId)) node.releasePointerCapture(press.pointerId);
          if (started) onend(kept);
        };
      }

      const off = on(node, "pointerdown", begin);
      return () => {
        off();
        stop?.(false);
      };
    };
  }
</script>

<!-- The corners come after the edges: they overlap at each corner, and the later one takes the press. -->
{#each SIDES as side (side)}
  <span data-board-edge data-side={side} aria-hidden="true" {@attach drag()}></span>
{/each}
{#each CORNERS as corner (corner)}
  <span data-board-handle data-corner={corner} aria-hidden="true" {@attach drag(corner)}></span>
{/each}
<span data-board-grip aria-hidden="true"><Icon name="tabler:arrows-move" size={16} />Drag to move</span>
