---
title: Bookmarks
description: Private bookmark records in the member's own space, and the routes that read and write them.
params:
  doc_kind: reference
---

# Bookmarks

A member bookmarks someone's page, a community or a card to find it again at `/me/bookmarks`. Only the member sees
their bookmarks, and nobody is told when their page is saved.

## The record

Each bookmark is one `sh.unset.bookmark` record (`lexicons/sh/unset/bookmark.json`) in the member's personal space,
`sh.unset.space.private`. The space is the only copy: Unset keeps no bookmark rows in Postgres.

- `subject` is the at-uri of what was saved: `at://<did>/sh.unset.actor.page/self` for a member's main page or a
  community's Overview, or `at://<did>/sh.unset.card/<rkey>` for a card.
- `createdAt` is when it was saved.
- The record key is the lowercase base32 (RFC 4648, no padding) of the first 20 bytes of SHA-256 of `subject`, so
  each subject has at most one bookmark and saving it again changes nothing.

A member holds at most 1,000 bookmarks. A bookmark whose subject can no longer be read is listed as no longer
available, and can still be removed.

## Routes

| Route                       | Needs                            | Does                                                      |
| --------------------------- | -------------------------------- | --------------------------------------------------------- |
| `GET /me/bookmarks`         | `profile` `read` on the caller   | Newest first, 30 a page (`?cursor=`); `?subject=` for one |
| `POST /me/bookmarks`        | `profile` `update` on the caller | Saves `{ subject }` and answers its key                   |
| `DELETE /me/bookmarks/:key` | `profile` `update` on the caller | Removes the caller's bookmark with that key               |

On the web, the bookmark button on profile and community pages posts to the page's `?/bookmark` action, and
`/me/bookmarks` lists them with a remove form on each row. Both work without JavaScript.
