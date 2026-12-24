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
`apps/web/src/routes/(app)/me/@[actor=actor]/+page.svelte`. A community's tabs use the same editor
(`src/lib/page-editor/page-editor.svelte`); its target (`src/lib/page-editor/target.ts`) says where it saves,
whose pictures it draws, which kinds it adds, and whether cards have their own audience or the page offers a
preview. An editor belongs to one member's page, or to one tab of one community, and never takes its drafts to another.
A tab's save names the community it was opened for, and is refused if the page's handle belongs to another one by then.
The member's page has everything on. A picture added on a community tab is the admin's own upload until the save
sends it to the community as the group.

## Edit mode and previews

Your profile opens in viewing mode, as visitors see it. At the far end of the header, three controls appear only to you
(`src/lib/profile/profile-header.svelte`): **Profile settings**, the pencil, which starts editing and,
pressed, stops it, and **View as**. A visitor's header has their follow, friendship, message, share and more actions
there instead. Brand's profile header recipe lays the row out. While editing, the header shows your page's public
address (`/@your-handle`, with a button that copies it).

The follow and the blocks of a signed-in visitor are read from their own data server. When it does not answer within 8 seconds, unset cannot tell whether they blocked the page's owner. The page then says so, sends no cards and leaves out every action that depends on it; sharing and reporting stay. Visitors who are signed out are not affected.

- Your avatar opens the About panel. In edit mode it has **Change picture**, which makes a picture of yours your
  avatar in every frame, round or square, and **Use generated avatar** to go back. Settings › Profile has the same.
- Each saved card's menu has **Who sees this**: Same as page, Everyone, Followers, Friends, Close friends, or Only me. A card cannot reach a wider audience than its page. If unset cannot read your page's audience, the editor says so, and the menu offers only Same as page and Only me until you reload. Save a card's other changes before changing its audience.
- **Editing** shows all your cards as drafts, including **Only me** cards. Nothing you change is stored until you save. Saved changes reach the card's audience without a separate publish step. The editor's address is `/me/@your-handle`; `/me/@<your DID>` goes there.
- **View as** lets you choose Public, Follower, Friend, Close friend or Me. A banner names the audience and what it sees; each view shows the cards that audience may read, using saved content rather than unsaved drafts. **Exit preview** goes back to editing, where your drafts stayed.

## Choosing who sees your cards

Choose your page's audience in **Settings › Privacy**, then narrow individual cards through **Who sees this**. The audiences include the levels above them in this table:

| Viewer       | Cards they can see                           |
| ------------ | -------------------------------------------- |
| Anyone       | Public                                       |
| Follower     | Public and Followers                         |
| Friend       | Public, Followers and Friends                |
| Close friend | Public, Followers, Friends and Close friends |
| You          | Every card, including Only me                |

Anyone can follow you without approval. Friendship requires acceptance; your close-friends list is yours to choose in **Settings › Privacy**. Adding someone to close friends gives them the lower audiences' content without making them a follower or creating a friendship.

The more restrictive of the page and card settings wins. For example, on a **Followers** page, a **Friends** card is visible to friends, close friends and you. A **Close friends** page keeps all its cards within close friends and you. **Same as page** inherits the page's current setting.

The public-list settings are separate preferences about publishing your follow or friend list. They do not control who can follow you or which cards someone can read. Turned on, unset.sh puts a public copy of each accepted follow (`sh.unset.graph.follow`) or friendship (`sh.unset.graph.friend`, `state: accepted`) in your repository, keyed by the other account's DID; your private space stays the source of truth and the copies follow it. Turned off, the copies are deleted from your repository, but apps that already read them may keep them. A sign-in from before this was asked for publishes nothing until you sign in again.

**Settings › Privacy** also sets who can send you friend requests (anyone, people who follow you, or nobody) and who may see your follower count (its own audience choice, Only me by default). unset.sh refuses a request your setting shuts out, and your inbox hides any that another app delivers.

## How the cards arrange themselves

The board has five columns on a desktop, three on a tablet and two on a phone. In the editor, your saved desktop positions remain in place. On a tablet or phone, cards pack into the available width in the same order and move only earlier or later while editing. A card may be shown smaller there than the size you chose; its name and its Size menu keep your size, and the name says how it is shown.

The order never changes by itself. A resized card, and the cards after a deleted one, keep their places in the order: a card that no longer fits where it was takes the next free cells.

Visitor views and audience previews pack the visible cards on desktop too. A hidden card reserves no space, and the remaining cards close up in the order of your page: one that does not fit beside the card before it starts further down, which can leave a gap. This display arrangement does not change the saved layout.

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
| **Alt + Up / Down**                     | Moves the card one place earlier or later on the page.                                                      |
| **Alt + Left / Right**                  | Moves the card one column across. Desktop board only.                                                       |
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
(`src/lib/page-editor/card-actions.ts`, `card-menu.svelte`). Inside a text card's words the menu starts with
Cut, Copy, Paste, Select all, the Markdown rows and **Turn into**; hold Shift to get the browser's own menu, with
spelling suggestions.

- First row: the card's form or add row (for example "Add link", "Edit code…"). Text cards have **Edit as
  Markdown…** and **Import Markdown file…** instead. Both show the Markdown for review before it replaces the words.
  A file over 256 KB is refused.
- **Move**: Move left, right, earlier and later, each with its shortcut. Earlier and later change places with the card
  before or after it, so only the first and the last card have one of them disabled. Left and right appear only on the
  desktop board, disabled where they change nothing.
- **Size**: a grid of every size the card's kind allows (width × height), with the size you chose checked.
- **Show**: only for cards that show their items in more than one way. Links: List or Icons. Projects: With
  descriptions or Titles only. Pictures: One picture, Carousel or Mosaic.
- **Style**: Filled, Outlined or Plain, limited to the styles that kind of card offers.
- **Turn into**: only inside a text card's words. It changes the block under the caret into another block type
  (`BLOCKS` in `src/lib/components/markdown-editor/words-actions.ts`).
- **Delete card**.

Right-clicking an item inside a card (a link, a button, a skill, a project, a picture) puts that item's rows first:
**Edit**, **Move up**, **Move down** and **Remove**. The form an item opens has a **Remove** button too, so removing one
needs no right-click.

## Adding a card

**Add a card** (the add tile after your cards, **N** on the board, or the command palette) opens a dialog that lists
every kind of card. Picking one adds it as a draft after your other cards, at its kind's starting size, selected, and
says so ("Links, 1 wide, 2 tall added. Not saved yet."). Focus then goes where you start filling it:

- **Text**: the card. Press Enter to write in it. An empty text card isn't saved.
- **Links, Contact, Skills, Projects**: the card's add row, so Enter opens the form for its first item.
- **Pictures**: the card. It starts empty, with an **Add picture** tile.
- **Code**: the code form opens. Cancel leaves the card empty; you can fill it in later or delete it.
- **Article**: the article form opens, because an article needs an address and a title before it can be saved. Pasting
  an https address, or leaving the field after typing one, fills the title, description, published date and cover from
  the page: web's `POST /me/link-previews` asks backend, which reads the page and its `og:image` through the egress guard,
  and the picture is then added as an ordinary upload. Only empty fields, or ones the last fill wrote, change. While the
  API reads as many pages as it can, or another one for the same member, the form says so (`link.busy`).
  Closing the form without them (Cancel, Escape or a click outside) takes the card away again, and focus goes back
  to the add tile.

A new card of any kind but text is saved even when its lists are empty. Visitors don't see a card until it has
something to show. Pictures and code cards start Outlined, as those kinds don't come Filled.

## Editing items, by kind of card

Cards of every kind but text are edited in place. An item is edited in a small form with **Done** and **Cancel**. Each form checks its limits as
you type after the first Done, and puts focus on the field that is wrong. Limits come from the lexicon and live in
`src/lib/card-board/content.ts`.

| Card     | What you can do                                                                                                                          | Limits                                                                             |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Text     | Write in place, or edit as Markdown.                                                                                                     | 20,000 characters; an empty card isn't saved.                                      |
| Links    | Add, edit, reorder and remove links: address, label, icon (automatic from the address, or one from the list). Show as a list or icons.   | 20 links. Addresses must start with `https://` or `http://`. Label 100 characters. |
| Contact  | Add, edit, reorder and remove buttons: a link or an email address, a label, and optionally a preset (book a call, hire, subscribe).      | 5 buttons. Label 40 characters. The email must be one plain address.               |
| Skills   | Add, edit, reorder and remove skills.                                                                                                    | 30 skills, 40 characters each.                                                     |
| Projects | Add, edit, reorder and remove projects: title, tag, description, an optional address and picture. Show with descriptions or titles only. | 15 projects. Title 120, tag 40, description 300 characters.                        |
| Pictures | Add a picture, edit its description, reorder pictures, remove one. Show as one picture, a carousel or a mosaic.                          | 100 pictures. Description 2,000 characters.                                        |
| Code     | Edit the file name, language and code in one form. The language is chosen from the file name unless you pick one.                        | Code 10,000 characters. File name 100.                                             |
| Article  | Edit the address, title, description, published date and cover.                                                                          | Title 200, description 300 characters.                                             |

A card of a kind this version doesn't know, or one that breaks Unset's rules, shows as "A card from another app". You
can move, resize or delete it, but not change what it holds.

### Editing pictures

A pictures card is drawn in the editor as readers see it: one picture, a carousel or a mosaic. Each picture it shows is
a button: click it, or press Enter or Space, to edit its description or take it off the card with **Remove picture**, or
right-click it (Shift+F10) to move or remove it. A removed picture stays in your library. A picture with no description says "No description". The pictures the display leaves out stay in reach: a carousel,
or one picture of several, keeps its count and arrows, and a mosaic's **+N** tile turns its second tile to the next
picture. Readers have the same arrows and the same **+N**. A picture you add, move or keep after a removal is turned to, so it shows. While the card is selected, its
**Add picture** button sits along the bottom with the arrows.

### Adding pictures

A picture is added from the pictures card's **Add picture** tile or its menu row, or from the **Picture** field of a
project's form or the **Cover** field of an article's form. Choosing a file sends it at once; the field says "Adding
…" while it goes. Only one picture goes at a time. Once added, the picture's description form opens (for a
pictures card), and the picture is saved with the card the next time you save. Until then it is a draft, which lasts a day: after that, a save names the
picture and asks you to remove it and add it again.

- Use a still JPEG, PNG, WebP or AVIF, up to 30 MB, at most 12,000 pixels on a side and 70 million in all. Each
  refusal says what to change: too large, not a picture, a moving picture, damaged, too detailed to store, 50
  pictures already added today, or another picture still being added.
- Pictures can be added where the API has a picture check: its Ozone, or none on a deployment whose accounts are all
  test accounts. Elsewhere the field says "Pictures can't be added here yet."
- A new picture can't be shown until it is saved: the page allows images from its own address only, so it shows its
  file name and size, marked "not saved yet". Once saved, the picture is drawn, in the editor too once the page has
  the saved card, and its form shows its description (or "No description"), marked "Saved". In a project's or
  article's form, the bin button beside it removes the picture.
- A saved picture whose file can't be read (gone from your PDS, or the PDS unreachable) shows the photo placeholder,
  still named by its description.
- If you signed in before pictures could be added, a save that holds a new picture asks you to sign in again, which
  grants the page what it needs.

Removing an item or a card can be undone from the save bar until your next change.

## Saving

Changes appear in a bar at the bottom of the window. It always stays in view, and the page leaves room under it.

- **Save** (or Ctrl+S) writes every changed card in one request. Only one save runs at a time.
- Words you put back after a save bring their picture back too, as the one you had. If it was deleted, or another
  app has put a different picture in its place, the card is refused, and the message says to remove it.
- A picture no public card shows any more is made private. While that has not worked yet, a notice above the board says
  that it can still be opened outside unset.
- **Discard** asks first, then puts the page back as it was when you opened it: cards you added go too.
- **Undo** brings back the last deleted card or item. It has no time limit, and stops when you make another change or
  a save goes through.
- Leaving the page with unsaved changes asks first. Switching to the public view does not.

A save can fail or finish only partly. Your unsaved changes stay on the page.

- **Too large.** One save can hold about 24 KB. The bar says so before sending anything. Shorten a card, or save in
  smaller steps.
- **Refused.** A card the API wouldn't write is named in the bar with the reason, for example an address that
  doesn't start with `https://`, a text that is too long, or a full page (100 cards at most). Fix what it says and
  save again. The wording is in `src/lib/page-editor/refusals.ts`.
- **Conflict.** The card changed somewhere else since you opened it, or was moved there and here. Copy your words, reload
  the page, then make the change again on the new version. What you typed stays in the editor until you do.
- **More people could read it now.** Your page, or the card, was opened up in another window after you wrote the words.
  Nothing of that card is saved, and its message says who could read it. Press **Save** again to save it for them. A
  page made for fewer people since stops nothing.
- **Signed out.** The bar links to sign-in. Your words are still on the page.
- **Sign in again for pictures.** Your sign-in is older than picture saving. The bar links to sign-in.
- **Save incomplete.** Some cards may already be saved while their audience copies still need updating. Choose **Retry** to finish, even if no cards remain marked as changed. The editor keeps saved card identities so the retry does not create those cards again.
- **No connection or a server error.** "That didn't go through. Try again in a moment."

## What isn't possible yet

- **Card titles.** The editor has no field for a card's own title (links, projects), or for a contact card's heading
  and words. Whatever the card already holds is kept.

## For maintainers

### Where the code is

| Path                                                             | What it holds                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/routes/(app)/me/@[actor=actor]/+page.svelte`                | The member's page: wires the shared editor to the profile's data, save action and preview.                                                                                                                                     |
| `…/+page.server.ts`                                              | The load and the `save` action; the route's body limit is its row in `src/lib/server/http/routes.ts`.                                                                                                                          |
| `src/lib/page-editor/`                                           | The shared editor's state: board, drag, keys, save flow, `drafts.ts`, `save-form.ts`, refusals, limits and selection. Also its board, menu and handles (`card-actions.ts` is the one list of menu rows), dialogs and save bar. |
| `src/lib/card-board/`                                            | Pure board logic: `layout.ts`, `packing.ts`, `placement.ts`, `drag.ts`, and the `content.ts` entry point described below.                                                                                                      |
| `src/lib/image-library/upload.ts`, `src/routes/(app)/me/images/` | Adding a picture: the page's call and its messages, and web's `POST /me/images`, which sends the file on to the API.                                                                                                           |
| `src/lib/image-library/library-image.ts`, `src/routes/images/`   | Drawing a saved picture: `drawingOf` gives a library image's `/images/<did>/<rkey>/<cid>` address, served by web.                                                                                                              |
| `src/lib/components/cards/`                                      | The read-only board (`card-board.svelte`) and each kind's body and form, shared by every page that shows cards.                                                                                                                |
| `src/lib/components/markdown-editor/`                            | The text card's editor (Milkdown Crepe). `blocks.ts`: selecting a block by its box, Alt + Up/Down and adding a line.                                                                                                           |

### Audience copies and recovery

The shared `@unset-sh/authz/visibility` policy defines the audience order used by the editor, API and owner previews. **Close friends** keeps the stored identifier `chosen`. The API copies follower cards into follower, friend and chosen spaces, friend cards into friend and chosen spaces, and chosen cards into the chosen space. Public cards remain in the public repository; **Only me** cards are never copied to an audience space. Existing space membership still decides who may read each copy with their own credentials.

In `apps/api/src/modules/page/audience-copies.ts`, withdrawal removes existing audience copies before a change can narrow access or remove content. If withdrawal fails, content is not changed. Publication then reads the current canonical records and page visibility, removing forbidden copies before adding permitted ones. A later failure can leave an audience without its cards, or with older words, until the page job publishes the page again, usually within a minute or two ([copies the audiences are owed](../../../api/docs/domains.md#copies-the-audiences-are-owed)). After a change to more people the API answers `late: true` then, and the privacy form and the editor say that the choice is saved and that some people get the cards a little later. A document-save response retains saved keys and CIDs with `stopped: pds_unreachable`, which the editor presents as **Save incomplete**.

A change to fewer people that fails part way, or is made while the member's PDS is away, is in effect all the same, and the API's page job finishes it ([how a card moves](../../../api/docs/domains.md#changes-to-fewer-people)). The editor marks such a card (`src/lib/page-editor/unfinished-notice.svelte`) and asks the member to choose only when the two copies differ, the card was opened again from outside unset, or its deletion was refused. A card that is still being moved is said to be, above the board and to a screen reader: its public copy may still be in the member's account, so nothing says that only its new readers see it (`src/lib/page-editor/still-moving.ts`). The notice goes with the next read of the page after the move, and Settings › Privacy says the same of the page. It also counts the cards that wait for the member's choice while the public repo still has a copy of them (`undecided` in the API's answer), and the notice of two versions says that others may still see the other one outside unset. unset shows a card to nobody else once its deletion was asked for. While a deletion is still tried the notice says so and offers **Show it again**; after a refusal it also offers **Delete it again**. The save bar says the same right after the save (`undeleted` in the answer). The pictures page (`/me/pictures`) does the same for a picture deleted there, and sends the keys of its records with the request, since the PDS that knows them may be away.

App saves, the page job and sign-in republication take turns on a member's page under one lease in PostgreSQL, wired in `apps/api/src/wiring/page-cards.ts` ([0026](../../../../docs/decisions/0026-long-work-holds-a-lease.md)). Each write asks first whether the lease is still held, which cannot cancel a PDS request already in flight. A late one is refused by the public repository's head, or by the fence in a space ([0024](../../../../docs/decisions/0024-a-fence-orders-writes-to-a-members-spaces.md)); a sign-in from before the fence also keeps the page's lock. Writes from other apps remain outside this lease, and these operations are not atomic across stores.

Existing audience copies need republication after changing the audience policy. A save or sign-in retries from current canonical state; sign-in does not wait for this work. There is no automatic backfill for inactive owners. Verify their audience copies before declaring the new policy available for every account; this guide does not establish that a deployment or backfill has run.

Within `src/lib/page-editor/`, `add-card-dialog.svelte` draws the card picker,
`editor-card-body.svelte` chooses the editable body for each kind, and `editor-save-bar.svelte` draws save notices
and controls. `editor-content-actions.ts` builds the content-specific menu actions. The other files there supply their state
and callbacks, including form submission, uploads and focus restoration.

Card-content callers import from `content.ts`, which re-exports the types and helpers. `content-model.ts` owns
content types, limits and item operations; `content-json.ts` parses the save form's JSON; `content-images.ts` updates
image uses and reconciles published drafts; `content-forms.ts` owns field values, validation and conversion back
to card content.

### Drawing pictures

Every picture is brand's picture tile (`data-picture`, `cards/picture-placeholder.svelte`, or the editor's tile button
in `pictures-body.svelte`, in the layout readers see): the photo icon, then an `<img>` of its library image with
`loading="lazy"` and `decoding="async"`, which brand lays over the tile. The `<img>` carries the description; while it
is there the tile drops its own `role="img"` and name. A draft, a reference to anything but an `sh.unset.embed.image` record, or one in
another DID's repository than the profile's own (compared exactly, as DIDs are case-sensitive) has no drawing: a card
another client wrote to the PDS could name someone else's picture, and web keeps the placeholder for it. The page's
`img-src 'self'` allows the same-origin `/images/` route, so no CSP change was needed.

A picture with a crop draws only that window over its tile (`image-library/cropped-image.svelte`): an SVG whose
viewBox is the window, since the CSP refuses a `style` attribute. A window that does not fit the file's pixel size
(`crop.ts` `acceptedCrop`) is dropped once the file loads, and the whole picture covers the tile. `/images/` always
answers the whole file to whoever may see the card, and the crop field tells the member so. An avatar is different: the
browser cuts it before it is sent (`crop.ts` `cropFile`).

When the route answers 404 or 503 the `<img>` is removed and the tile is the image again. `cards/picture-drawing.ts`
notices the failure with an attachment rather than an `onerror` attribute: for an `onerror` on an `<img>`, Svelte's
server markup writes an inline `onerror="this.__e=event"` to replay an early error after hydration, which the app's
`script-src` refuses. The attachment listens for `error` and treats an image the browser already gave up on as
failed. Without script the server's `<img>` stays, and a failed one shows its description as the browser's alt text.

### Card content and layout rules

A save sends a card's content whole, in the key order the owner's read gives it and without `surface`, with every image
use (a project's picture, an article's cover, each picture's library image and crop) as it was read or as a draft added
since. The API refuses the whole save (422) for a value it does not know or a string over its schema, so
`src/lib/card-board/content.ts` offers only known values and holds each field to the lexicon's limits, in graphemes
(which a member counts) and UTF-8 bytes (which the lexicon's `maxLength` counts).

`layout.ts` reads a page's places as `sh.unset.actor.page#gridPlace` describes: five columns, sizes clamped to the
card's type limits, and a card that overlaps an earlier one takes the next free full-width row in reading order. A
move, a resize or a gap closing up never takes a card past another, apart from a drag and Alt + Left or Right, which
choose a cell. A tablet and a phone pack the cards in the desktop's order (`packing.ts`) and never store the result;
`placement.ts` holds the classes that place a cell in all three, which are classes rather than style attributes
because the page's CSP refuses inline styles.

### Editor components

- `board-handles.svelte`: a press on a resize corner or move edge captures the pointer and becomes a drag after a few
  pixels. Each time it crosses into another cell (`drag.ts`, from the board's measured width, columns and gaps) the page
  lays the board out again. Releasing keeps the change; Escape, a cancelled pointer or the window losing focus gives it
  back. A cell the page moves in the document loses the capture, so a lost capture is taken back while the pointer is
  still down. The handles are hidden from assistive technology; Alt and Shift with the arrows do the same from the keyboard.
- `cards/item-popover.svelte`: Bits UI's Popover places the form below its item, and Floating UI's shift then flip slide
  it along the item or put it above. Bits' shift moves only along the item, so a taller form would run off the window; the
  form is therefore capped at the room measured on the side it opens (`--bits-popover-content-available-height`) and
  scrolls inside itself, and the item is brought into view as the form opens. `collisionPadding` keeps it clear of the
  sticky header and the floating save bar. The content is named a dialog (`ITEM_FORM_ROLE`), which keeps the card selected
  while focus is in it.
- `shell/chat-dock.svelte`: the box draws the menu, window and minimised tab; the shell only sizes the frame to what the box
  reports. The menu takes the viewport below the top bar, transparent, so the box draws its scrim; a window alone is 360×560
  at the bottom right (the whole screen on a phone) and a minimised one 288×64.

### Styling

Only `@unset-sh/brand` styles the board: its Card board recipe, `data-*` attributes and tokens, and the
shadcn-svelte components copied from it. Don't add colours, fonts or token copies here. A missing token or recipe is
a request to brand (see the web instructions in `apps/web/AGENTS.md`).

### How a save maps to the API

The page's `save` action reads one entry per card from parallel form fields (`op`, `rkey`, `cid`, `text`, `layout`,
`surface`, `content`; `save-form.ts`) and sends them to `PATCH /me/page/documents` in reading order. When the page's load
said that the member has no page yet (`noPage`), the form also holds `firstPage`, without which the API makes none. When
it said that the page is missing though they had one or chose who sees it (`pageGone`), each conflict says that the page
isn't there and to choose who sees it, which makes it; the drafts stay, so the choice is made in another tab.
`toSend` chooses the entry for each card:

| `op`      | When                                                         | Carries                                                    |
| --------- | ------------------------------------------------------------ | ---------------------------------------------------------- |
| `edit`    | A text card is new, or its words changed.                    | The words; layout and surface if changed.                  |
| `content` | A saved card's items changed, or a new card of another kind. | The card's content as JSON; layout and surface if changed. |
| `restyle` | Only the surface changed.                                    | The surface.                                               |
| `place`   | Another card moved or reordered, and this one didn't change. | Its layout, so the page keeps the order.                   |
| `delete`  | A saved card was deleted.                                    | Nothing else.                                              |

A new card has an empty `rkey` and `cid`, which tells the API to create it: an `edit` for a text card, a `content`
entry with the card's layout and surface for any other kind. Its `key` is the record key it is made with, a TID the
editor chose when the card was added (`#lib/record-key.ts`); the field is empty on every other entry. A form without the field is from a page opened before an update: it is refused
as a whole (`http.page_outdated`), and the words stay in the editor. An `edit` or `content`
entry of the member's own page also names its `audience`: whom the editor showed as reading the card, by the card's own
level and the page's, the stricter of the two. An entry that moves a saved card says in `from` where the card may be:
where it opened, and where a save with no answer yet put it. A new article goes only once its form has an address and a
title.

The API takes one entry per card. An answer lists `conflicts` and `refused` entries by index, which `problemsOf` in
`refusals.ts` maps back to the card. Its `saved` entries give each new card its `rkey` and `cid` by the same index.

An image use is either a library image already on the card (`{image: {uri, cid}, alt, crop?}`) or a picture added
since (`{draft, alt, crop?}`), in a pictures card's `images`, a project's `image` or an article's `cover`. The save
publishes each draft where it was sent; the answer names no images, so `draftsAfterSave` reads the reloaded card and
takes the library image at each draft's place (`publishedDrafts` and `withPublished` in `content-images.ts`, exported
through `content.ts`). From then on the content names that library image, so the next save never publishes the
draft again. The API does not remove a published draft: it keeps every draft until its day is out.

The browser sends a picture to web's own `POST /me/images` as `multipart/form-data`, never to the API. That route
takes up to 30 MB plus 64 KiB for the form's envelope, the largest body of any route, so it sets adapter-node's
`BODY_SIZE_LIMIT` (`src/lib/server/http/body-cap.ts`); every other route keeps its own limit. It sends the file's bytes
on to the API's `POST /me/images` as `application/octet-stream` (`uploadImage` in `src/lib/server/backend/pictures.ts`,
composed into the accounts adapter by `accounts.ts`). Eden Treaty 2.0.0-rc.1 sends any object body as JSON, so that
one call uses the shared `client.ts` fetch directly.
Each refusal is a catalog code (`picture.*`), answered as plain text like the gate's own. See
`apps/api/src/shared/documents/own-documents.ts` and `save-content.ts`.

The route's work is in `receive.ts`, with its numbers in `limits.ts`:

- **One at a time.** Web holds one upload per member and four in all, taken before the body is read
  (`upload-places.ts`). The member's second, from another tab too, is refused at once with `picture.busy`. So web holds
  at most four pictures (about 120 MB) at a time. A place lasts as long as its body can be in memory: until the API
  answers, or, for a body that is refused while it still arrives, until it is cut off, a second after the answer. The
  answer's `connection: close` alone does not end the read. The file is passed on as it came, not copied. A member who
  leaves ends the call to the API too, so its places are free again.
- **When all four are taken.** The next member waits in line for up to 10 seconds, and none of their picture is read
  meanwhile. For each one in line, the upload that arrives slowest gives up its place, if it has had 5 seconds and came
  in at under 64 kB a second over the last 5. Its sender gets `picture.too_slow` and can try again. A picture that has
  arrived whole keeps its place. With nobody in line, a slow connection has the full time below. Whoever gets no place in
  10 seconds, or finds 40 in line, gets `picture.crowded` ("Pictures are busy right now").
- **Two deadlines.** Receiving the picture may take 66 seconds: a 30 MB picture and its envelope over an uplink of at
  least 4 Mbit/s, with 5 seconds to spare. A slower connection gets `http.deadline` for a full-size picture and can
  send a smaller one. The API then has 40 seconds from when the body has arrived, for its conversion (30 seconds by
  default) and the internal transfer. The route's own deadline is both, the 10 seconds in line and 5
  more: 121 seconds. Bun's `node:http` (1.4) sets no inactivity timeout on the server, and its request timeout, 5
  minutes, is longer than the route's 121 seconds, so a quiet 40 seconds while the API converts does not cut the connection.
- **Why an endpoint, not a form action.** The cards sit inside the page's save form, where another form can't nest,
  and an action on the owner page would share its policy, raising Save's 24 KB body limit to 30 MB. The gate answers
  its own refusals as plain text, which SvelteKit's `deserialize` can't read either way.

### Drafts and saves

`drafts.ts` holds each card as a `Draft`: the record it opened from (`rkey`, `cid`, `card` and the `opened…` fields)
and how it stands now. `card` is what the owner's read sent, without keys and place; a text card's words are `text`,
and a card with items holds them in `content` (null for the other kinds). `deleted` marks a saved card the next save
deletes: it leaves the grid but stays among the drafts until then. Drafts stay in reading order, which a move rewrites
to match the grid, and new cards take the first free cells after the last one, so a save sends their place with them.
A new article without an address and title, or an embed without an address, is `unfinished`: the lexicon requires
them, so it is not sent, and closing its form takes it away. A new pictures card with no picture is left out of a save.

`toSend` follows the table above with these details:

- A saved card whose content and surface both changed goes as one `content` entry, since the API takes one entry per
  card (`card_repeated`).
- When any card moved, every other saved card goes as a `place`, since the page keeps the order of the cards a save
  names. A page stored in another order than the board shows, as after a change of who sees a card, is no change: it
  sends nothing. A saved card's layout goes only when it changed; a new card's always does.
- Empty words are never sent. Emptying a card does not delete it: it keeps its stored words and is still restyled and
  placed.

`draftsAfterSave` reconciles the drafts once a save has answered and the cards reloaded:

- A draft keeps its edits and its id. A deleted card the answer names leaves the page; if its delete was undone while
  the save was out, it stays as a new card (text or content) that the next save creates again.
- A saved draft takes the reloaded card's `cid` only when that card holds the words or content and surface that were
  sent. A card still on the opened CID was not written; one with other words was changed elsewhere, so the draft keeps
  its CID and its next save reports the conflict. Its layout is taken once the card sits where it was sent. The API
  stores the text it is sent unchanged (`apps/api/src/shared/documents/save-document.ts`).
- A new card is found by its `key`, whether the answer names it, says it is a conflict or never came; two cards that
  hold the same are never confused. The draft takes the card's `cid` only when the card is still as it was sent. One
  changed in another window, or made by another app at that key, is not written over: the draft stays new, and each save
  of it is a conflict the member is told about.
- A confirmed create keeps the answer's `rkey` and `cid` even if the reload is missing or differs. Its fields stay
  dirty, so a retry updates that identity or conflicts instead of creating another card.

- An edit made while the save is out stays. A draft put back to how it opened (an Undo, words typed back) holds no edit
  of the card it opened, but it differs from what the save writes: `putBack` finds it, it counts as unsaved from then
  on, and once the save lands it is an edit of the saved card. After a conflict it is kept over the other version, on
  the CID it opened, so saving it reports the conflict again and overwrites nothing. A new card deleted while the save
  made it is deleted by the next save, unless it was changed elsewhere since: then it stays on the page.
- When the answer names a version the reload does not show (the page could not be read again), what was sent is taken as
  opened under that version.
- Undo of a change made since the submit stays on offer and undoes only that change. An Undo from before the submit goes
  with the save.

A save that gets no answer, or the server's own failure with no list of what was written, may have landed.
`save-flow.svelte.ts` keeps what it sent until the page is next read, sends again whatever was put back since, and on
that read takes what did land as opened. The next Save sends every card again, a new one under the same key. What the
lost save wrote comes back as a conflict, and the page read with that answer shows it is the member's own: it is not
reported, and Save goes on once by itself with what is left, now on the right `cid`. It does so only if nothing was
changed since the press of Save. A new card deleted, or a new text card emptied, after a lost answer counts as unsaved
until the page is read, and Save then deletes it if it was made.

That one save without a press needs an answered save whose own page read succeeded and settled the lost one, with
nothing changed since the press and nothing refused. After a page read that failed, nothing is sent: the words stay and
Save is offered.

#### Who a save is for

`card-readers.svelte.ts` keeps, for each card, the fewest people the editor has shown as reading it since its unsaved
words began, and the save names them (`audience`). A new read of the page moves that only to fewer people. It starts
anew once the card holds nothing unsaved. The API answers `audience_widened` when more people would read the card now,
and the editor then warns about that card and says who. The warning is about the card's readers, not its words, so
typing on does not take it away, and it says nothing of any other card. Only a press of Save made while the save bar
shows it names the wider level, for that card alone. Sign out's save is not that press: it sends nothing while a warning
is shown. A page level that cannot be read counts as the member alone.

What happens to one card, by what it is and what comes next (a page has one save out at a time):

| The card is                 | Typing                            | Save                                  | The page is read                    | The page cannot be read |
| --------------------------- | --------------------------------- | ------------------------------------- | ----------------------------------- | ----------------------- |
| saved                       | unsaved, for the people shown now | –                                     | follows the page                    | stays                   |
| unsaved                     | stays                             | sent, naming the fewest shown         | words stay; only fewer people count | stays                   |
| sent                        | waits for its own Save            | ignored                               | waits for the answer                | waits                   |
| without an answer           | goes with the next Save           | sent again, same key, same people     | settled: saved, or unsaved          | stays; nothing is sent  |
| refused: more would read it | warning stays                     | sent for the people the warning names | warning names them anew, or goes    | stays; says to reload   |
| in conflict                 | stays on the version it opened    | conflict again                        | stays                               | stays                   |

An answer makes a sent card saved, or unsaved if it was typed on; refused; in conflict; or without an answer.

A reload that is not a save's (a theme change, the way back from the public view) lets unedited drafts follow their
card and adds cards no draft holds. Edited drafts, new cards and drafts whose card is missing stay as they are, so a
reload never drops typed words; a page holding only empty new cards takes the reloaded cards instead.

`saveBytes` measures the request body as SvelteKit's `enhance` sends it, `application/x-www-form-urlencoded`
(`new URLSearchParams(form_data)`, SvelteKit 3.5.3 `src/runtime/app/forms/client.js`), which the gate checks against
the route's `maxBody`.

### Tests

From `apps/web`:

```sh
bunx vitest run src/lib/card-board src/lib/page-editor src/lib/components/cards "src/routes/(app)/me"
bun run check
```

The first covers layout, packing, drag, content limits, menu rows, drafts, the save form, refusals and selection. The
second runs the type check, the import boundaries and the build. Keyboard, focus and screen-reader behaviour have no
automated browser test here; check them by hand in both themes.
