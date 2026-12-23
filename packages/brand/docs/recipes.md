# Recipe markup

The markup that `recipes.css` styles. Each recipe is opt-in (`data-recipes="true"` on the root) and
styles documented attributes only; behaviour belongs to the consumer.

## Prose

A container marked `data-prose` sets one scale for the markdown editor (Milkdown Crepe 7.23.0) and the page
that shows it. Headings carry `data-level`, the markdown depth, because the page sets its headings one element
level below the profile name. Body is 1rem/1.65 in a 68ch measure. Levels 1, 2 and 3 are 1.5rem, 1.25rem and
1.125rem; 4 to 6 are body size; all are weight 600 in the heading face. In the editor a heading sits .75rem
below what comes before it, the same as the gap between blocks on the page, and is flush at the top when it
opens the card (Crepe's own 16 to 32px gaps do not apply). A quote keeps a visible bar.

## Card board

The profile page's grid of cards. The page container is `data-card-board` and the grid inside it
`data-board-cells`; each cell is `data-board-cell`, placed by the consumer with `grid-column` and `grid-row`.
There are five columns from 930px, three from 590px and two below, read back from `--board-columns` by the
consumer's packing. Rows are square. The breakpoint uses range syntax so a fractional width under zoom (929.5px)
falls on the same side as Tailwind's `@max-[930px]`. A row grows past square when a card's words need it.

Editing (`data-editing` on the board): the selected cell carries a quiet edge two steps outside its own;
keyboard focus keeps the full ring. Resize corners (`data-board-handle` with `data-corner` nw, ne, sw or se)
and the move edge (`data-board-edge`) show only on the selected cell. A corner is a 24px target, 44px on touch,
where only the bottom-end corner shows; its target grows up and inward so a card at the board's edge never
makes the page scroll sideways. The actions button (`data-board-actions`) sits inside the top-end corner; the
menu's size grid and Shift + arrows cover the corners that are hidden on touch. The size grid follows the
type's widest size (`data-columns` 1 to 5, default 3).

## Card kinds

- Pictures: `data-pictures` with `data-layout="one|mosaic|carousel"`. Each tile is `data-picture` (an `<img>`,
  or a placeholder `<div>` holding an icon); `data-more` is the last mosaic tile's "+N". A carousel's controls
  row is `data-carousel-controls`, its arrows `data-carousel-arrows`, its counter `data-carousel-count`.
  The row leaves the card's bottom-end corner free for a round button there, and an outline button in it has the
  page's ground and the `--input` edge, so it shows on a picture of any colour.
  `data-layout="edit"` is the editor's layout: square tiles (a `<button data-picture>`, each with its own
  missing-alt tag), scrolling down past the card's height, with the add tile (`data-role="add-item"`) last. In a
  bled card the grid keeps a .5rem inset so tiles clear the edge and rounded corners.
- Links: `data-link-list` on a `<ul>` of rows (icon, label in a `<span>`, `data-arrow` at the end), or
  `data-link-icons` on a `<ul>` of icon-only tiles, each link with its accessible name.
- Projects: `data-projects` (a `<ul>`) lays `data-project` items side by side, at least 10rem each, scrolling
  sideways with snapping. An item holds an optional `data-picture`, a title (`<strong>` or a link), a description
  `<p>` and `data-project-meta`. As many whole items fit as the cell allows (`--projects-in-view`); narrower than
  two, they stack and scroll down.
- Article: `data-article` puts `data-article-cover` beside a text column of title, description (three lines)
  and `data-article-meta`.

## Generated avatar

The `ascii-framed-v1` avatar is an inline SVG marked `data-generated-avatar` whose glyphs are `<text>`
elements. It carries both drawings of one build, `data-variant="square"` and `data-variant="circle"`, and
takes the shape of the element it sits in: the circle inside a round container (`.rounded-full`), otherwise the
square, also through a frame marked `data-avatar` that lays a photo over it, whose corner follows the drawn size (`data-corner` small below 24px, medium to 63px, large from 64px).
The consumer picks the ink (`data-ink` 1 to 5, the chart colours). Frame glyphs, the ring and dots are
`data-part="frame"`; accent glyphs are `data-part="accent"`.
