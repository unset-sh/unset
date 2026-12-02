# 0001: How the profile page's card grid is stored

Status: proposed, for Alex's review with unset #312. It implements the profile design he approved on 2026-12-01. Date: 2026-12-01.
Nothing is published, so these changes need no new NSIDs.

## Placement stays on the page

`sh.unset.actor.page` keeps each card's place on the grid in `cards[].layout`, as `x`, `y`, `w` and `h` on a grid
5 columns wide.

- The page owns the place, not the card: a card may be listed on more than one page.
- One page write moves any number of cards at once. Blento stores x/y/w/h on each card record instead
  (`app.blento.card`), so a move there rewrites every card it touches.
- Explicit x/y is needed for a free desktop position. Growing a card up or left from a corner changes x/y and w/h;
  only the final values are stored, as react-grid-layout does.
- Tablet (3 columns) and phone (2 columns) are derived by packing in `cards` order and never stored (the card board
  being built in apps/web; today's reader shows narrow screens one column wide).
- Writers should list `cards` in the order the desktop grid shows them (top row first, then left to right), so reading
  order, packing order and readers that ignore layout agree.
- The lexicon sets no maximum on `x`, `y`, `w` or `h`. Limits cannot change once published, and one stored
  `x: 9` would fail validation of the whole page. Readers clamp instead.

## Size limits are the app's rule

How large each kind of card may be (text 2×2 to 5×4, pictures 1×1 to 5×3, links 1×1 to 2×4, contact 1×1 to 3×1,
code 2×1 to 5×3, projects 1×1 to 5×1, skills 1×1 to 3×2, article 2×1 to 4×3) is not in the lexicon. Other apps may
size cards their own way, and the PDS does not enforce our limits on other writers anyway. Our editor keeps to
them, our API refuses a save that breaks them, and readers clamp what they find.

## Card bodies

`sh.unset.card` `content` is an open union, so a later kind of card (a Bluesky post, an event) needs no new card
NSID. Readers hide a card whose kind they do not know.

| Card     | Body                                                               |
| -------- | ------------------------------------------------------------------ |
| Text     | `sh.unset.md.defs#document`                                        |
| Pictures | `sh.unset.card.pictures` (replaces `sh.unset.embed.defs#pictures`) |
| Links    | `sh.unset.card.links`                                              |
| Contact  | `sh.unset.card.contact` (was `sh.unset.card.buttons`)              |
| Code     | `sh.unset.card.code` (new)                                         |
| Projects | `sh.unset.card.projects` (was `sh.unset.card.showcase`)            |
| Skills   | `sh.unset.card.skills` (new)                                       |
| Article  | `sh.unset.card.article` (new)                                      |

- Display choices are one field name, `show`, with `knownValues`: pictures `one`, `carousel` or `mosaic`; links
  `list` or `icons`; projects `full` or `titles`. Absent or unknown means the default, so an unknown value never
  hides the card, as an `enum` would. "Automatic" is stored as an absent field, never as the word `auto`.
- A link's `icon` is now a name from the reader's own set (`website`, `email`, `bluesky`, `github` and so on), or
  absent for automatic. This replaces the uploaded icon blob chosen on 2026-11-25 (unset-sh/lexicons #9): no upload, no re-encoding, no
  untrusted image in the reader.
- A contact `#email` button gains an optional `label`.
- An article stores what it shows (address, title, description, cover image, date). Readers never fetch the linked
  page. Reading a `site.standard.document` record to prefill it is a later, separate choice.
- Pictures and code have no filled surface: readers draw `filled` as outlined. A lexicon cannot make one field's
  values depend on another, so the rule is in the description.
- No appearance or theme field (Alex deferred it).

## Evidence

- Lexicon spec, evolution rules (atproto.com/specs/lexicon): closed unions and size limits cannot change after
  publication; `knownValues` is open.
- Lexicon style guide (atproto.com/guides/lexinomicon): prefer `knownValues` to `enum`, prefer open unions.
- `@atproto/lex-builder` 0.1.23 output in `src/generated/`: `knownValues` narrows types only; an open union is
  `l.typedUnion(refs, false)`.
- Blento: a live `app.blento.card` record with x/y/w/h and a page key,
  <https://aturi.to/profile/cameron.stream/app.blento.card/3medc73v76ktq> (seen 2026-12-01).
- react-grid-layout README, <https://github.com/react-grid-layout/react-grid-layout>.
