---
title: Bookmarks
description: Private bookmark records in the member's own space, and the routes that read and write them.
params:
  doc_kind: reference
---

# Bookmarks

A member bookmarks a page, a community or a card to find it again at `/me/bookmarks`, and their plugins may add
records and links there too. Only the member sees their bookmarks, and nobody is told when their page is saved.

## The record

Each bookmark is one `community.lexicon.bookmarks.bookmark` record, Lexicon Community's bookmark
(`packages/lexicons/lexicons/community/lexicon/bookmarks/bookmark.json`), in the member's personal space,
`sh.unset.space.private`. Other apps write this record to the public repository; unset never does, and does not read it
there. The space is the only copy: unset keeps no bookmark rows in Postgres.

`subject` is what was saved and `createdAt` when. The record key is a TID, new for each save. The page makes it with the
button, so a save sent again after a lost answer is the same record.

unset saves these addresses, up to 2,048 characters:

- `at://<did>/<collection>/<rkey>`: a public page or community (`sh.unset.actor.page/self`), a public card
  (`sh.unset.card`), or any other public record;
- the full address, in its space, of a page or card shared with followers, friends or chosen people. The profile API gives
  it only to a reader who may see the page or card now;
- an `http` or `https` link with no user name or password in it.

An address is compared letter by letter and is never fetched. Each has one bookmark: of several records for it, which
another app may make, the oldest counts. A member keeps at most 1,000 records. An address another app saved that unset
cannot open is listed as text, and can be removed.

## Opening one

The list does not say whether a protected page or card can still be seen. Its link opens the owner's page with the
bookmark's key (`/@<owner>?bookmark=<key>`), and the page answers as for any visit, with today's access. When exactly the
saved address is not on it, the page says that what was bookmarked is not available. It says the same for something
deleted, moved to other readers, made public or no longer shared with the member, and shows nothing in its place. An
address that names a narrower copy than the card's own level, as another app may save, also reads as not available.

## Routes

| Route                         | Needs                            | Does                                                                                                                                              |
| ----------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me/bookmarks`           | `profile` `read` on the caller   | Each with its `records`. Newest first, 30 a page, 100 at most (`?cursor=`); `?subject=` for one; `?owner=<did>` for that page and its saved cards |
| `POST /me/bookmarks`          | `profile` `update` on the caller | Saves `{ subject, key }` and answers its `records`; what is saved already answers its first bookmark                                              |
| `POST /me/bookmarks/removals` | `profile` `update` on the caller | Removes the `{ records }` named, each `{ key, version }` as a bookmark gave it                                                                    |

A bookmark's `records` are all those of its address, whichever app made each. A removal names the ones the member was
shown, so one that is sent again or arrives late never takes a bookmark saved since. A record already gone is no failure.
One that is another version by now is kept, and the answer is 409 `bookmark_changed`. The PDS's delete takes no version,
so the check comes right before it. A change of unset's own in between has the delete refused; one by another app is not seen. When a removal stops part way, asking again removes the rest.

Share, and "Copy link" in the right-click menu, leave out the bookmark's key and the card it opened.

On the web, the bookmark button on pages and cards posts to the page's `?/bookmark` action, and each row of
`/me/bookmarks` has a form to remove it. Both work without JavaScript.

The records are in the member's data download, and deleting the account deletes them.

## Plugins

A plugin can only add, with `sh.unset.plugin.bookmark.add` ([plugins](../plugins.md)): it cannot list or remove, and the
answer does not say whether the address was saved before. It may save 30 an hour for each member, counted in Valkey;
without Valkey it is refused. Core makes the record's key from the member, the plugin, the address and what the run was
started for, so a call made again in one run, or by an event Core runs again, is the same record even when the first
write lands late. A member's own next run is a new save. What it saved is the member's, and stays when the plugin is
removed.

Every write to a member's bookmarks holds one lock per member (a Postgres advisory lock), so two saves of one address at
the same moment make one bookmark. A save or removal that has lost that lock, for example at a database failover, sends
no more writes and fails. One already sent is refused by the PDS once a later change was made: each ends the private space's
[fence](../decisions/0024-a-fence-orders-writes-to-a-members-spaces.md), so it neither brings a removed bookmark back nor
removes one saved again.
