---
title: "Editing your profile page"
description: "How the owner's card board works: edit mode, keyboard and menus, each kind of card, saving, and what is not possible yet."
weight: 25
type: docs
params:
  doc_kind: guide
---

Your profile page is a board of cards. This guide is for the person who owns the page, and for the maintainers who
change the editor. It describes what the code does today; "What isn't possible yet" lists what is missing.

The editor is the page at `/me/@<actor>`, in
`apps/web/src/routes/(app)/me/@[actor=actor]/+page.svelte`.

## Edit mode and the public view

The header has two links, **Edit** and **Public**
(`src/lib/components/profile/profile-header.svelte`).

- **Edit** shows your cards as drafts. Nothing you change is stored until you save.
- **Public** (`?view=public`) shows only what the public read returns, as a visitor would see it. It never uses your
  own read of the page, so a card a visitor can't see is not shown there. You can't edit in this view, and your
  drafts are kept while you look.

The board has five columns on a desktop, three on a tablet and two on a phone. On a tablet or a phone cards move only
up and down.

## Selecting a card

Click a card, or move focus to it, to select it. A selected card shows its ring and its resize handles. Pressing
anywhere outside the board, a menu, a dialog or the save bar, or tabbing past the board, deselects it.

### Keyboard

Tab visits the cards in the order the board shows them. A card's own items (links, buttons, skills, projects,
pictures, an article's title) join the tab order only while that card is selected, right after the card.

These keys work when focus is on the card itself, not on a field or button inside it, so typing is never a move.

| Key                                     | What it does                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **N**                                   | Opens "Add a card". Works anywhere on the board except in a field or the words.                             |
| **Alt + arrow**                         | Moves the card one step. On a tablet or phone only Up and Down work.                                        |
| **Shift + Left / Right**                | Makes the card narrower or wider.                                                                           |
| **Shift + Up / Down**                   | Makes the card shorter or taller.                                                                           |
| **Enter**                               | Text card: writes in it. Code card: opens its form. Other cards: goes to the first item, or to its add row. |
| **Delete**                              | Deletes the card and moves focus to the next one.                                                           |
| **Shift + F10** or the menu key         | Opens the card's menu.                                                                                      |
| **Escape**                              | Inside a card: back to the card. On the card: deselects it. During a drag: cancels it.                      |
| **Ctrl + S** (**Command + S** on a Mac) | Saves, when there is something to save.                                                                     |

A move or resize that can't go further says so ("Already at the edge", "that is as far as it goes"). Each change is
announced to screen readers, ending in "Not saved yet".

The command palette also offers "Add a card" while you are editing. Each card has an actions button (the three dots)
with the same rows as the right-click menu, for keyboard and touch. With a pointer you can also drag a selected card,
or its handles to resize it; Escape cancels the drag.

## The right-click menu

Right-click a card to open its menu
(`src/lib/components/profile/card-actions.ts`, `card-menu.svelte`). Inside a text card's words the menu starts with
Cut, Copy, Paste, Select all, the Markdown rows and **Turn into**; hold Shift to get the browser's own menu, with
spelling suggestions.

- First row: the card's form or add row (for example "Add link", "Edit code…"). Text cards have **Edit as
  Markdown…** and **Import Markdown file…** instead. Both show the Markdown for review before it replaces the words.
  A file over 256 KB is refused.
- **Move**: Move left, right, up and down, each with its shortcut. Left and right appear only on the desktop board. A
  move that changes nothing is disabled.
- **Size**: a grid of every size the card's kind allows (width × height).
- **Show**: only for cards that show their items in more than one way. Links: List or Icons. Projects: With
  descriptions or Titles only. Pictures: One picture, Carousel or Mosaic.
- **Style**: Filled, Outlined or Plain, limited to the styles that kind of card offers.
- **Turn into**: only inside a text card's words. It changes the block under the caret into another block type
  (`BLOCKS` in `src/lib/components/ui/markdown-editor/words-actions.ts`).
- **Delete card**.

Right-clicking an item inside a card (a link, a button, a skill, a project, a picture) puts that item's rows first:
**Edit**, **Move up**, **Move down** and **Remove**.

## Adding a card

**Add a card** (the add tile after your cards, **N** on the board, or the command palette) opens a dialog that lists
every kind of card. Picking one adds it as a draft after your other cards, at its kind's starting size, selected, and
says so ("Links, 1 wide, 2 tall added. Not saved yet."). Focus then goes where you start filling it:

- **Text**: the card. Press Enter to write in it. An empty text card isn't saved.
- **Links, Contact, Skills, Projects**: the card's add row, so Enter opens the form for its first item.
- **Pictures**: the card. It starts empty, because pictures can't be added until upload exists.
- **Code**: the code form opens. Cancel leaves the card empty; you can fill it in later or delete it.
- **Article**: the article form opens, because an article needs an address and a title before it can be saved.
  Closing the form without them (Cancel, Escape or a click outside) takes the card away again, and focus goes back
  to the add tile.

A new card of any kind but text is saved even when its lists are empty. Visitors don't see a card until it has
something to show. Pictures and code cards start Outlined, as those kinds don't come Filled.

## Editing items, by kind of card

Cards of every kind but text are edited in place. An item is edited in a small form with **Done** and **Cancel**. Each form checks its limits as
you type after the first Done, and puts focus on the field that is wrong. Limits come from the lexicon and live in
`src/lib/card-board/content.ts`.

| Card     | What you can do                                                                                                                        | Limits                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Text     | Write in place, or edit as Markdown.                                                                                                   | 20,000 characters; an empty card isn't saved.                                      |
| Links    | Add, edit, reorder and remove links: address, label, icon (automatic from the address, or one from the list). Show as a list or icons. | 20 links. Addresses must start with `https://` or `http://`. Label 100 characters. |
| Contact  | Add, edit, reorder and remove buttons: a link or an email address, a label, and optionally a preset (book a call, hire, subscribe).    | 5 buttons. Label 40 characters. The email must be one plain address.               |
| Skills   | Add, edit, reorder and remove skills.                                                                                                  | 30 skills, 40 characters each.                                                     |
| Projects | Add, edit, reorder and remove projects: title, tag, description and an optional address. Show with descriptions or titles only.        | 15 projects. Title 120, tag 40, description 300 characters.                        |
| Pictures | Edit a picture's description, reorder pictures, remove one. Show as one picture, a carousel or a mosaic. You can't add one.            | 100 pictures. Description 2,000 characters.                                        |
| Code     | Edit the file name, language and code in one form. The language is chosen from the file name unless you pick one.                      | Code 10,000 characters. File name 100.                                             |
| Article  | Edit the address, title, description and published date. The cover stays as it is.                                                     | Title 200, description 300 characters.                                             |

A card of a kind this version doesn't know, or one that breaks Unset's rules, shows as "A card from another app". You
can move, resize or delete it, but not change what it holds.

Removing an item or a card can be undone from the save bar until your next change.

## Saving

Changes appear in a bar at the bottom of the window. It always stays in view, and the page leaves room under it.

- **Save** (or Ctrl+S) writes every changed card in one request. Only one save runs at a time.
- **Discard** asks first, then puts the page back as it was when you opened it: cards you added go too.
- **Undo** brings back the last deleted card or item. It has no time limit, and stops when you make another change or
  a save goes through.
- Leaving the page with unsaved changes asks first. Switching to the public view does not.

A save can fail in these ways; in each, your changes stay on the page.

- **Too large.** One save can hold about 24 KB. The bar says so before sending anything. Shorten a card, or save in
  smaller steps.
- **Refused.** A card the API wouldn't write is named in the bar with the reason, for example an address that
  doesn't start with `https://`, a text that is too long, or a full page (100 cards at most). Fix what it says and
  save again. The wording is in `src/routes/(app)/me/@[actor=actor]/refusals.ts`.
- **Conflict.** The card changed somewhere else since you opened it. Copy your words, reload the page, then make the
  change again on the new version.
- **Signed out.** The bar links to sign-in. Your words are still on the page.
- **No connection or a server error.** "That didn't go through. Try again in a moment."

## What isn't possible yet

- **Picture upload.** You can't add a picture to a pictures card, or upload for an article or project cover. Adding
  waits for the upload route (`POST /me/images`), so there is no add tile rather than one that does nothing.
- **Card titles.** The editor has no field for a card's own title (links, projects), or for a contact card's heading
  and words. Whatever the card already holds is kept.

## For maintainers

### Where the code is

| Path                                                      | What it holds                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `src/routes/(app)/me/@[actor=actor]/+page.svelte`         | The editor: selection, keyboard, drag, add dialog, save bar.                                                                  |
| `…/+page.server.ts`, `save-form.ts`                       | The load, and the `save` action that reads the form.                                                                          |
| `…/drafts.ts`                                             | The drafts, and `toSend`, which turns them into the entries of a save.                                                        |
| `…/refusals.ts`, `limits.ts`, `selection.ts`, `policy.ts` | Refusal wording, size limits, what keeps a selection, the route's body limit.                                                 |
| `src/lib/card-board/`                                     | Pure board logic: `layout.ts`, `packing.ts`, `placement.ts`, `drag.ts`, and `content.ts` (items, limits, validation).         |
| `src/lib/components/profile/`                             | The board, its menu and handles (`card-actions.ts` is the one list of menu rows), and `cards/` for each kind's body and form. |

### Styling

Only `@unset-sh/brand` styles the board: its Card board recipe, `data-*` attributes and tokens, and the
shadcn-svelte components copied from it. Don't add colours, fonts or token copies here. A missing token or recipe is
a request to brand (see the web instructions in `apps/web/AGENTS.md`).

### How a save maps to the API

The page's `save` action reads one entry per card from parallel form fields (`op`, `rkey`, `cid`, `text`, `layout`,
`surface`, `content`; `save-form.ts`) and sends them to `PATCH /me/page/documents` in reading order. `toSend` chooses
the entry for each card:

| `op`      | When                                                         | Carries                                                    |
| --------- | ------------------------------------------------------------ | ---------------------------------------------------------- |
| `edit`    | A text card is new, or its words changed.                    | The words; layout and surface if changed.                  |
| `content` | A saved card's items changed, or a new card of another kind. | The card's content as JSON; layout and surface if changed. |
| `restyle` | Only the surface changed.                                    | The surface.                                               |
| `place`   | Another card moved or reordered, and this one didn't change. | Its layout, so the page keeps the order.                   |
| `delete`  | A saved card was deleted.                                    | Nothing else.                                              |

A new card has an empty `rkey` and `cid`, which tells the API to create it: an `edit` for a text card, a `content`
entry with the card's layout and surface for any other kind. A new article goes only once its form has an address and
a title.

The API takes one entry per card. An answer lists `conflicts` and `refused` entries by index, which `problemsOf` in
`refusals.ts` maps back to the card. Its `saved` entries give each new card its `rkey` and `cid` by the same index;
`draftsAfterSave` in `drafts.ts` takes them only when the card at that `rkey` holds what was sent. See `apps/api/src/domains/profile/own-documents.ts` and `save-content.ts`.

### Tests

From `apps/web`:

```sh
bunx --bun vitest run src/lib/card-board src/lib/components/profile "src/routes/(app)/me"
bun run check
```

The first covers layout, packing, drag, content limits, menu rows, drafts, the save form, refusals and selection. The
second runs the type check, the import boundaries and the build. Keyboard, focus and screen-reader behaviour have no
automated browser test here; check them by hand in both themes.
