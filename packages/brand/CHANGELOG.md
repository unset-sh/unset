# @unset-sh/brand

## Unreleased (monorepo only)

Brand is no longer published (Alex, 2026-12-02): `packages/brand` is the source of truth and the
workspace apps read it directly. These are the changes since v0.1.1, gathered from the retired changesets.

- New identity from the 2026-12-18 brand kit: F2 (lockup) and 07 (mark) replace the three-ring mark, with the wordmark alone as a third file, each in on-light (`#202020`) and on-dark (`#eeeeee`) versions. The favicon is one leaf pair from 07, the app and apple-touch icons are 07, and the link card shows F2. The `unset-mark-*` files and the `mark.*` geometry tokens are gone.
- Colours from the same kit: the cool Graphite greys become pure neutrals (canvas `#fcfcfc` / `#191919`, text `#202020` / `#eeeeee`), and links, visited links, the focus ring and the text selection take the text colour instead of Pacific and lavender. Inline links keep their underline. Success, warning and danger are unchanged.
- Component polish rules: distinct pressed states, raised Light tabs, Pacific selection and carets, and readable description measures. The app-chrome, view-switch and font-weight rules are documented.
- Icons `user-star`, `users-plus` and `users-check` (Tabler) for the profile follow and friendship controls.
- Icon `saved-filled` (Tabler 3.52.0 `bookmark-filled`), the filled state of `saved` for a bookmark that is set.
- Member page look (sh.unset.actor.style): five page accents (`--page-accent-blue`, `violet`, `rose`, `orange`, `green`), each checked at 4.5:1 on every surface and under the primary foreground, and serif and system face stacks (`--font-page-serif`, `--font-page-system`) from the device, with `data-page-accent` and `data-page-type` recipes.
- Card board: the actions button shows while its cell is hovered or holds focus, and on every cell on a touch screen, so a mouse user no longer needs a right-click to find Size, Style and Delete.
- Projects: in a container narrower than two items (a phone), the projects stack and scroll down instead of sitting in a sideways row where only the first showed.
- Links: a long label in a link row wraps instead of being cut off, and its icon and arrow no longer shrink away. In a list under 11rem wide (a card one column wide) the arrow is left out, so ordinary words fit whole.
- Pictures: the carousel's arrows have the page's ground and a 3:1 edge, so they show on a picture of any colour, and the controls stay clear of a button on the card's bottom-end corner.
- Card board: while editing, a code card's copy button and, on touch, a card's first row of link icons keep clear of the
  actions button.
- Pictures: a new picture's file name and size stand above the carousel's controls instead of under "Add picture", in place of the icon.
- The `tokens.json` export, a second name for `contract.json`, is gone. Nothing imported it.
- The generated avatar takes the circle through a frame marked `data-avatar`, which lays a photo over it.
- The generated avatar's glyphs can no longer be selected, so they stay out of copied text.
- Add `NativeCheckbox` and `NativeRadioGroup` (gallery `src/lib/components/native-checkbox/` and `native-radio-group/`): shadcn-svelte's Checkbox and RadioGroup, with the same props, look and check icon, drawn on native inputs so forms work with no script. A checked native input keeps the primary fill (`extensions.css`).
- Add `NativePopover` (gallery `src/lib/components/native-popover/`), the one popover that opens with no script: the HTML popover attribute styled as shadcn-svelte's PopoverContent, for visitors who run no JavaScript. Bits UI's Popover needs script.
- Add the pinned Simple Icons 16.38.1 Brave, DuckDuckGo, Mojeek and Wikipedia drawings for search-engine attribution; retain local assets and trademark provenance.
- Dark primary is full ink (`#e8eeef`) instead of `#abb1b3`, which matched muted text and made a primary button look disabled.
- Add nine Tabler 3.52.0 drawings, copied from the pinned archive, for the requests, blocking, security and handle
  flows: `user-plus`, `user-check`, `user-minus`, `ban`, `flag`, `key`, `fingerprint`, `at` and `arrows-exchange`, with
  the aliases `follow`, `following`, `unfollow`, `block`, `report`, `handle` and `move`.
- Every mark and icon file has a transparent background (decision 0005): the `unset-mark-on-*` tiles are now `unset-mark-square-*`, the favicon follows the device theme, and the 16/32/192/512 PNGs are gone; the apple-touch icon is the one PNG.
- A bled card's code or pictures body takes the card's rounded corners, and an open menu (dropdown, context or menubar, and their submenus) no longer draws a focus ring around itself when it holds focus without a highlighted row.
- Write the card board's column breakpoints in range syntax (`width < 930px`, `width < 590px`), so a fractional container
  width under zoom (929.5px) gets the same column count as the web app's Tailwind container variants.
- Card board: a `data-board-content` wrapper between a cell and its card passes the cell's size on, and every cell-to-card rule (fill and clipping, plain hover outline, drag lift, new-card entrance) also reaches a card inside that wrapper.
- Add five Tabler 3.52.0 drawings, copied from the pinned archive: `arrows-move` (the card board's move cursor and grip)
  and `brand-bluesky`, `brand-github`, `brand-mastodon` and `brand-matrix` for the profile's links card.
- Card board: on a touch screen the selected card's resize corner no longer reaches past the board's edge, so a card in the right-hand column no longer makes the page scroll sideways. The add row under an empty list's message is centred with it.
- The generated-file banner in `tokens.css` and `tailwind.css` now says `bun run build`. No token, value or export changes.
- Add the card board's second set of recipes: the actions button (`data-board-actions`, shown on the selected cell on a
  touch screen and whenever it has keyboard focus; on a touch screen only the bottom-end resize corner stays, so 44px
  targets never overlap), the dashed add tile (`data-board-add`), the "Drag to move" grip (`data-board-grip`) shown while
  a move edge is hovered or the cell is dragged, an entrance for a new draft card (`data-new`), view transitions named
  from each cell itself (`view-transition-name: match-element`, class `board-cell`), size grids up to five wide
  (`data-menu-grid` with `data-columns`), a key inside a filled button, and a scrolling region inside a cell
  (`data-board-scroll`) whose bottom fade goes away at the end where scroll-driven animation is supported.
- Add the card board recipes for the profile page (Alex, 2026-12-01, the design review's interactive mockup). A container
  marked `data-card-board` holds a grid marked `data-board-cells` of square cells (`data-board-cell`): five columns at
  930px and wider, three from 590px and two below, exposed as `--board-columns`. A card marked `data-bleed` runs to its
  edge (pictures, code). With `data-editing` on the board, the selected cell (`data-selected`) or a focused one takes the
  focus ring outside its edge, a plain card shows a dashed edge, the selected cell shows four resize corners
  (`data-board-handle` with `data-corner`) and a move edge (`data-board-edge` with `data-side`), a dragged cell
  (`data-dragging`) lifts, an editable piece (`data-editable-item`) shows a dashed edge on hover, an add row is
  `data-role="add-item"` and a picture with no description is tagged `data-role="missing-alt"`. A context menu's size
  choices sit in a grid of three (`data-menu-grid`), and an alert marked `data-elevated` floats with a shadow (the save bar).
- Card kind recipes, second pass: projects keep at least 10rem each and scroll sideways; `data-carousel-arrows` groups a carousel's arrows; an article clamps its description to three lines, takes `data-article-meta` at the bottom and uses one column without a cover.
  
  In a short cell a project's description gives way first, so its title and meta line stay whole. The gallery's code block no longer writes an inline style for the default first line (Content Security Policy `style-src-attr`).
- Recipes for the profile board's card kinds: pictures (`data-pictures` with `data-layout`, `data-picture`, `data-more`, `data-carousel-controls`, `data-carousel-count`), links (`data-link-list`, `data-link-icons`), contact (`data-contact`, `data-contact-actions`), code (`data-code`, `data-code-header`, `data-code-lang`), projects (`data-projects`, `data-project`, `data-project-meta`), skills (`data-chips`, `data-chip`) and article (`data-article`, `data-article-cover`).
- Add card surfaces: a card with `data-surface="outlined"` keeps a border-coloured edge with no fill or shadow, drawn
  as an outline so that forced-colours mode keeps it, and one with `data-surface="plain"` has no fill, edge or shadow. A card with neither, or `data-surface="filled"`, is unchanged.
  
  Words selected in the markdown editor (a Milkdown `.ProseMirror` inside `data-recipes="true"`) take the selection role.
  An alert's actions (`data-slot="alert-action"`) take their own column beside its title and description instead of
  covering them; an alert with an icon is unchanged.
- Add a standard 1200 × 630 Unset link image at `logo/unset-link-card.png`. The fixed Graphite card uses the official mark and Space Grotesk, with no content-specific information. Consumers can use it when a page has no specialized preview.
- Carry back the unset.sh design system (decision 0003): cool graphite greys with Dark mirroring Light, a softer
  primary, new `chart-1` … `chart-5`, Light warning `#986107`, sea-blue and lavender code numbers and names, a 5px
  radius, `--font-weight-*` roles that are 20 lighter in Dark, a 1.75 icon stroke, and the component rules for
  pressed and selected states, selection and caret, description measure, input groups and progress fills. Tailwind's
  `dark` variant now follows `data-theme` in `shadcn.css`, so consumers no longer declare it.
- Lighten the dark-theme modal backdrop from 60% to 50% black, so the page behind a dialog or the palette stays visible.
- A block selected whole in the markdown editor takes a neutral shade that reaches a little past its words, and the line that
  shows where a dragged block will land is solid in the text colour, so both read in dark and light.
- The card editor's items: pictures gain `data-layout="edit"`, every picture as a square tile button with its own missing-alt tag and the add tile last; a skill chip (`button[data-chip]`) and a project's title button inside its `<strong>` are styled as buttons, the title cut short with an ellipsis.
- A `<button>` inside a card title (the article editor's title) is drawn as the title, and a bled card's field error (a refused pictures save) gets the card's inset edge.
- Empty inside a card uses a 1rem inset instead of upstream's page-sized 3rem, so a narrow card's empty message stays on one line.
- Card board, final review: the add tile centres its icon and label; context menus and their submenus are opaque; a focused link or project row draws its ring inside itself, so its scrolling list no longer clips it; and the floating save bar shows its tone on the border only, on the card surface, so its buttons keep their own colours.
- Add the generated avatar (ascii-framed-v1, Alex, 2026-12-01, the avatar design handoff): an `--avatar-ground` token
  (the sunken surface in dark, white in light) and a recipe for an inline SVG marked `data-generated-avatar`. The SVG
  carries both drawings of one build (`data-variant="square"` and `data-variant="circle"`) and takes the shape of the
  element it sits in: the circle inside a round container (`.rounded-full`), otherwise the square, whose corner follows
  the drawn size (`data-corner` small 3px, medium 5px, large 10px). Its ink is one of the chart colours (`data-ink` 1 to
  5), frame glyphs, the ring and dots are `data-part="frame"` in the line colour, and accent glyphs `data-part="accent"`
  in the link colour.
- An input group's focus outline now goes round the whole group instead of round the bare input inside it, so it no longer
  covers the group's icon (the command palette's search icon, for one).
  
  Command palettes get two recipes too: a command row that is a link reads as a row (no link colour or underline), and a
  group heading that shows a key puts it at the end.
- Outline and ghost buttons drawn as links (`<a>`) take the foreground colour instead of a consumer's base link colour, which failed contrast on their dark fill (4.32:1). In the components layer, so utility classes still win.
- Link rows (`data-link-list`) and link tiles (`data-link-icons`) also style a `<button>` item, so the editor can draw each item as a real button that opens its form.
- Menu grid: the context menu's radio check mark is hidden too (it carries only a class, not a data-slot), so it no longer overlaps the chosen size's label.
- Point contract source metadata at `packages/brand` in the Unset
  workspace, and update contributor commands for Bun workspaces. Publication
  continues in the legacy brand repository until its release moves here.
- Draw a native checkbox or radio button in the primary colour (`accent-color`) instead of the browser's own blue, so a form that
  works with no script still matches the brand.
- Add the `nav-link` role: a link drawn as navigation (a menu row, a tab, a side list entry) has no underline and takes
  the colour of its own classes or its surroundings instead of the link colour.
- The focused Markdown box and the card editor's words no longer draw brand's blue focus outline (the selected cell's ring marks the card), and the neutral selection shade is a little stronger (22% of the text colour).
- Selected words in the markdown editor and in a source textarea (`data-source`) sit on a slightly stronger neutral shade of their surface instead of the blue selection tint. A focused source textarea darkens its fill a shade instead of drawing the blue focus ring; an invalid one keeps its danger ring and forced colours keep a system outline.
- Icons: add Tabler's `news` drawing (3.52.0), for the article card, so it no longer shares `file-text` with the text card.
- Add the Pacific accent (Alex, 2026-11-30) to the interface: the focus ring (`--ring`) and the selection fill
  (`--selection`) now use the link colour, `#00677f` on light and `#55bdd4` on dark, instead of the neutral foreground.
  Primary actions stay neutral.
- A picture tile's drawing (an `img` inside any `[data-picture]`, not only a button) covers the tile, with its placeholder icon showing through while it loads.
- A picture field's current-picture text can be given as lines (spans), each kept to one row with an ellipsis, so a long file name never hides the size.
- Picture upload recipes:
  - a picture tile can name its file in a caption (`data-caption`), and the missing-description tag is compact in the editing layout;
  - the add tile stacks its icon over its words in the editing layout;
  - an add row that is sending a file (`aria-busy="true"`) shows a solid edge and a sliding bar;
  - a file field (`Input type="file"`) draws its chooser as the outline button;
  - a picture field's current picture is one row (`data-picture-now`): a small tile, what it is, then Remove.
- Add the profile header recipe (data-profile-header, data-view-switch at the far end, a mono data-profile-handle), show
  only whole projects and snap to the next one, and keep a card scrolled into view while editing clear of the save bar.
- A project's picture on the projects card sits beside its text as a 3.5rem square, so it stays visible in a one-row card.
- A project on the projects card can show its picture: a `data-picture` tile first in the item, 16:9 under the rule, giving up height on a short card; its description keeps to one line so the title, description and tag still show.
- A project's title button in the editor is at least 24px tall (WCAG 2.5.8 minimum target size), and the pictures edit grid keeps a .5rem inset so its tiles clear a bled card's edge and rounded corners.
- Headings in the markdown editor sit .75rem below what comes before them, matching the gap between blocks on the page
  that shows the card, and flush at the top when they open it, replacing Crepe's 16 to 32px top gaps.
- Add the prose recipe: one body size, heading scale, measure and quote bar for markdown, applied to the editor's text and
  to any container marked `data-prose` whose headings carry `data-level`.
- Add the sideways scroll cue: a row marked `data-scroll-cue="x"` shows a soft edge on each side with more to scroll to.
- Add pinned Simple Icons 16.38.1 logo drawings in `icons/simple-icons/icons.json` (CC0-1.0 data; each logo stays its owner's trademark), starting with Tangled, for links to other services. Same shape as the Tabler data (`drawings` of `["path", { d }]`), drawn filled in `currentColor`.
- Draw words selected in the markdown editor as a 30% tint of the selection colour with the words keeping their own colour,
  instead of the full-strength fill, which was hard to read against a card.
- A focused source textarea (`data-source`) also draws a 2px border in the text colour (3.15:1 dark, 4.86:1 light against its resting border), so its focus is clear without the blue ring.
- Recipes: `data-source` on a Textarea draws it as source text (monospace on the sunken surface, filling its container), and `data-count` keeps a running count's digits steady. For the profile card's Edit as Markdown dialog.
- Add a system theme: `data-theme="system"` on the root element follows the device's
  `prefers-color-scheme`, using the light values when the device prefers light and
  the dark ones otherwise. Dark stays the default. The README shows the matching
  Tailwind `dark` variant.
- Grow buttons to the large pointer target (44px) on a touch screen, so the default, small and extra-small buttons and the icon buttons are as easy to hit as the bars' own controls. A mouse keeps the compact sizes.
- While the board is edited, an unselected card's scrolling regions (`data-board-scroll`, `data-projects`, the pictures edit grid) clip instead of scrolling, since their items are out of the tab order until the card is selected.

## v0.1.1

### Patch Changes

- 6a072f9: **Migration required from 0.1.0.** At the owner's request, the first contract and
  guide release is 0.1.1. This initial 0.x transition is incompatible with the old
  token format despite its patch version. Pin an exact version and follow
  `docs/migration.md`; see `docs/decisions/0006-brand-initial-contract-version.md` at the repository root.

  Replace the sheet-only token format with a versioned brand contract, resolved
  theme data, generated CSS and optional Tailwind/shadcn style adapters. The
  `tokens.json` export now aliases the new contract shape; consumers using the old
  `color.tokens` structure must migrate.

  Adopt Graphite neutrals, Pacific/lavender content-link states, coordinated
  feedback colours, Tabler icon data and Moss & clay syntax. Preserve existing
  mark/font assets and licences. Publish the same contract used by the Hugo brand
  guide and interactive component gallery, with no website runtime dependencies
  in the package. See `docs/migration.md` for consumer changes and rollout steps.

  The guide identifies its contract version and links to release history for
  package availability. Publication status is external state, so the contract
  does not store a fixed `scope.published` flag that becomes stale after release.
