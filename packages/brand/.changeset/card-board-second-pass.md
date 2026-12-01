---
"@unset-sh/brand": minor
---

Add the card board's second set of recipes: the actions button (`data-board-actions`, shown on the selected cell on a
touch screen and whenever it has keyboard focus; on a touch screen only the bottom-end resize corner stays, so 44px
targets never overlap), the dashed add tile (`data-board-add`), the "Drag to move" grip (`data-board-grip`) shown while
a move edge is hovered or the cell is dragged, an entrance for a new draft card (`data-new`), view transitions named
from each cell itself (`view-transition-name: match-element`, class `board-cell`), size grids up to five wide
(`data-menu-grid` with `data-columns`), a key inside a filled button, and a scrolling region inside a cell
(`data-board-scroll`) whose bottom fade goes away at the end where scroll-driven animation is supported.
