---
title: Page style
description: The public record that names a member's accent colour and typefaces, and the routes that read and write it.
params:
  doc_kind: reference
---

# Page style

A member chooses how their pages look: an accent colour and a pairing of typefaces. The choice is public and lives in
their own repo, so it travels with the account to any app that honours it.

## The record

The look is one `sh.unset.actor.style` record (`packages/lexicons/lexicons/sh/unset/actor/style.json`) at record key `self` in the
member's repo, beside `sh.unset.actor.profile/self` and `sh.unset.actor.page/self`.

- `accent` is one of `default`, `blue`, `violet`, `rose`, `orange` or `green`.
- `typography` is one of `default`, `editorial`, `classic`, `mono` or `system`.
- `createdAt` is when the member first chose a look.

Each value is a name, never CSS: a reader maps it to its own checked colours and fonts. No record, a missing field or
a value the reader does not know reads as `default`. A save validates only the fields it changes, keeps every other
field another app wrote, and writes with a compare-and-swap on the record it read. Saving `default` keeps the record
rather than deleting it.

A member's own look comes with its version, `cid`: the record's CID, or empty while there is no record. A save sends the
`cid` its choice was made over. A look changed since then, in another tab or app, answers `conflict` and nothing is
written, unless the look already holds the choice, as when a save's answer was lost and it is sent again.

Writing the record needs the `repo:sh.unset.actor.style` OAuth scope. It is asked for but not required to sign in, so
a member who signed in before it was asked for keeps their session and is asked to sign in again when they first save
a look (`scope_missing`).

## Routes

| Route                       | Needs                            | Does                                                           |
| --------------------------- | -------------------------------- | -------------------------------------------------------------- |
| `GET /me/style`             | `profile` `read` on the caller   | Answers `{ accent, typography, cid }`                          |
| `PATCH /me/style`           | `profile` `update` on the caller | Sets the fields given (at least one) over the look `cid` names |
| `GET /users/:actor/profile` | public                           | Carries the member's `style`, whatever the page's visibility   |

A public page reads the record from the AppView's index first, then from the member's PDS. A look that cannot be read
is the default look and never fails the page.

## Theme tokens, later

A future optional `tokens` map is reserved for theme mods: each key must be a brand token name, and the API checks
each value by the token's type before it writes. It is documented here only; the lexicon does not define it yet.
