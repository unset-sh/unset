---
"@unset-sh/brand": minor
---

Add the card board recipes for the profile page (Alex, 2026-12-01, the design review's interactive mockup). A container
marked `data-card-board` holds a grid marked `data-board-cells` of square cells (`data-board-cell`): five columns at
930px and wider, three from 590px and two below, exposed as `--board-columns`. A card marked `data-bleed` runs to its
edge (pictures, code). With `data-editing` on the board, the selected cell (`data-selected`) or a focused one takes the
focus ring outside its edge, a plain card shows a dashed edge, the selected cell shows four resize corners
(`data-board-handle` with `data-corner`) and a move edge (`data-board-edge` with `data-side`), a dragged cell
(`data-dragging`) lifts, an editable piece (`data-editable-item`) shows a dashed edge on hover, an add row is
`data-role="add-item"` and a picture with no description is tagged `data-role="missing-alt"`. A context menu's size
choices sit in a grid of three (`data-menu-grid`), and an alert marked `data-elevated` floats with a shadow (the save bar).
