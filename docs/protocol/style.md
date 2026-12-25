---
title: Page style
description: Where a member's look is kept, the accent colour and typefaces it names, and the routes that read and write it.
params:
  doc_kind: reference
---

# Page style

A member chooses how their pages look: an accent colour and a pairing of typefaces. The choice is public and lives in
their own repo, so it travels with the account to any app that honours it.

## Where it is

The look is the `style` of the member's main page, `sh.unset.actor.page/self`
(`packages/lexicons/lexicons/sh/unset/actor/page.json`, `#style`). It is public whatever the page's visibility.

- `accent` is one of `default`, `blue`, `violet`, `rose`, `orange` or `green`.
- `typography` is one of `default`, `editorial`, `classic`, `mono` or `system`.

The earlier place is a record of its own, `sh.unset.actor.style/self`
(`packages/lexicons/lexicons/sh/unset/actor/style.json`), with the same two fields and `createdAt`. unset no longer
writes one. One that is there counts while the page carries no `style`, or while there is no page: the two are never
mixed. When the page cannot be read, the look is the default, since the
earlier record may have been replaced ([decision 0032](../decisions/0032-a-look-is-part-of-its-page.md)).

Each value is a name, never CSS: a reader maps it to its own checked colours and fonts. No look, a missing field or a
value the reader does not know reads as `default`. A save validates only the fields it changes and keeps every other
field another app wrote, in the look and in the page. Saving `default` keeps the look rather than deleting it.

A member's own look comes with its version, `cid`: the CID of the `style` itself, of the earlier record while that one
counts, or empty while there is no look. A save sends the `cid` its choice was made over. A look changed since then, in
another tab or app, answers `conflict` and nothing is written, unless the look already holds the choice, as when a
save's answer was lost and it is sent again. A card moved or a level chosen meanwhile is no conflict.

A look is saved in the page, with whatever the earlier record held of it. The same commit deletes that record, since
it would show again once the page is deleted. A grant that may not delete it saves the look all the same, and leaves
the record for a later save. Sign-in asks for no more on that record than to delete it
(`repo:sh.unset.actor.style?action=delete`). The write takes the page's lease and swaps on the repo's head.

A member who has no page is refused with `no_page`, and nothing is written: a look alone would publish a page nobody
asked for. Appearance then names both ways to a page, and keeps the choice on the form to save after it: a first card, or,
where a page is gone or was never made after its level was chosen, choosing again who can see it. Such a page takes no
card before that. The save reads only the public repo, so it cannot tell which of the two it is. An
earlier record they have stays as it is and still shows.

What makes a page is its record, not its cards. Taking the last card off leaves the record with an empty list, so the look
stays and can be changed. A page another app made, with no cards of ours or none at all, gets the `style` and nothing
else: no level and no list of cards. A page that is deleted takes its look with it.

## Routes

| Route                       | Needs                            | Does                                                           |
| --------------------------- | -------------------------------- | -------------------------------------------------------------- |
| `GET /me/style`             | `profile` `read` on the caller   | Answers `{ accent, typography, cid }`                          |
| `PATCH /me/style`           | `profile` `update` on the caller | Sets the fields given (at least one) over the look `cid` names |
| `GET /users/:actor/profile` | public                           | Carries the member's `style`, whatever the page's visibility   |

A public page reads both records from the AppView's index first, then from the member's PDS. A look that cannot be read
is the default look and never fails the page.

## Theme tokens, later

A future optional `tokens` map is reserved for theme mods: each key must be a brand token name, and the API checks
each value by the token's type before it writes. It is documented here only; the lexicon does not define it yet.
