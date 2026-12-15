---
title: Bookmarks
description: Private bookmark records in the member's own space, and the routes that read and write them.
params:
  doc_kind: reference
---

# Bookmarks

A member bookmarks someone's page, a community or a card to find it again at `/me/bookmarks`, and their plugins may save
records and places in their own pages there too. Only the member sees their bookmarks, and nobody is told when their
page is saved.

## The record

Each bookmark is one `sh.unset.bookmark` record (`packages/lexicons/lexicons/sh/unset/bookmark.json`) in the member's personal space,
`sh.unset.space.private`. The space is the only copy: Unset keeps no bookmark rows in Postgres.

A record holds exactly one of:

- `subject`, the at-uri of what was saved, with a DID: `at://<did>/sh.unset.actor.page/self` for a member's main page
  or a community's Overview, `at://<did>/sh.unset.card/<rkey>` for a card, or any other record (a plugin may save a
  Bluesky post), which the page lists as a plain link;
- `place`, `{ plugin, href }`: a place in a plugin's page, which opens that page with `href` as its location hash.

`via` names the plugin that saved it, and is absent when the member did. `createdAt` is when it was saved. The record
key is the lowercase base32 (RFC 4648, no padding) of the first 20 bytes of SHA-256 of `subject`, or of
`<plugin>#<href>` for a place, so each has at most one bookmark and saving it again changes nothing.

A member holds at most 1,000 bookmarks, theirs and their plugins' together. A bookmark whose subject can no longer be read is listed as no longer
available, and can still be removed.

## Routes

| Route                       | Needs                            | Does                                                                                                          |
| --------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /me/bookmarks`         | `profile` `read` on the caller   | Newest first, 30 a page (`?cursor=`); `?subject=` for one; `?owner=<did>` for every card saved from that page |
| `POST /me/bookmarks`        | `profile` `update` on the caller | Saves `{ subject }` and answers its key                                                                       |
| `DELETE /me/bookmarks/:key` | `profile` `update` on the caller | Removes the caller's bookmark with that key                                                                   |

Only public cards can be bookmarked one by one: the profile API gives a public card its record key (`rkey`), which is
already readable in the member's repo, and gives cards shared with followers or friends none (Alex, 2026-12-09).

On the web, the bookmark button on profile and community pages, and on each public card, posts to the page's
`?/bookmark` action. `/me/bookmarks` lists the bookmarks with a remove form on each row, and links a card bookmark to
`#card-<rkey>` on its page. Both work without JavaScript.

## Plugins

`sh.unset.plugin.bookmark.add`, `.list` and `.remove` (`docs/plugins.md`) each need their own grant. A plugin saves a
record or a place in its own page, never another plugin's, and lists and removes only bookmarks whose `via` is its
name. It may save 30 an hour for each member (counted in Valkey, so removing them does not reset the count; without
Valkey, its records saved in the last hour are counted). Removing the plugin deletes the places in its page; the
records it saved stay the member's. Every write to a member's bookmarks holds one lock per member (Postgres advisory
lock), so a plugin's save never replaces a bookmark the member made at the same moment.
