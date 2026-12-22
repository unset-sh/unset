---
title: Notification settings
description: Which senders' notifications a member sees and counts on the bell, where that is kept, and how delivery reads it.
params:
  doc_kind: reference
---

# Notification settings

Settings > Notifications lists everything that can send the member a notification. For each sender the member chooses
whether its notifications are shown, and whether they count on the bell.

## Senders

The list is built from what can send, not written by hand:

- **Security**: new sign-ins and changes to the member's Messages key. Always shown and counted, and drawn locked
  (Alex, 2026-12-10). The record can't turn it off.
- **People**: follows, follow requests and friend requests.
- **Communities**: requests to join a community the member admits people to, and being let into one. One
  "All communities" row, and one row for each community the member is in (`community:<group DID>`, from the group
  host's `getActorGroups`), which follows the All communities row until changed. The community page's bell opens its
  row. Hiding a community here only keeps it out of the member's inbox: its requests still show on the community's
  Activity tab. If the group host can't list the member's communities, only the All communities row is drawn.
- **Each plugin the member installed that holds the notify grant**. A plugin that loses the grant leaves the list.
  Its page links to the plugin's permissions, where the grant itself is taken away. Hiding a plugin doesn't change
  its grant.

## The record

The member's choices are one `sh.unset.notification.settings` record with the key `self`
(`packages/lexicons/lexicons/sh/unset/notification/settings.json`), kept in their private space (`sh.unset.space.private`) beside their
other preferences.

- `sources` holds one entry for each sender the member changed: `source` (`people`, `communities`, `community:<group DID>` or `plugin:<name>`), `show` and
  `badge`. A sender with no entry is shown and counted (a community follows the `communities` entry). A sender set back to both on leaves the record, and a community set back to what `communities` says leaves it too.
- Readers keep the first entry for a sender and ignore entries they don't know.
- A save sends only the senders changed on the page. The API reads the record, applies the changes and writes it
  back, holding a per-member lock. Space writes take no `swapRecord` (`com.atproto.space.putRecord` in
  `@atproto/pds` 0.6.4), so the record's CID is read again just before the write, and a record changed elsewhere in
  between answers `conflict`.
- Removing a plugin drops its entry, and leaving a community drops that community's.

## Delivery

Before a notice is stored, the API asks the member's settings:

- A hidden sender's notice is dropped. A plugin is still answered `ok`, after its hourly count, so it can't learn the
  member's settings.
- A notice from a sender kept off the badge is stored with `counted` false: it is listed, but the bell doesn't count
  it.

Delivery never reads the PDS on each send. It reads a cached copy in the cache Valkey (or the process without one).
A save replaces the copy, and a missing copy is filled once from the space; a read made outside the member's lock only
fills an empty copy (`SET NX`), so it never replaces a save's. A copy lasts an hour, or five minutes when the space
couldn't be read. Settings that can't be read deliver everything, because a mute is a preference, not a security
control.

A change made in another app reaches delivery through the space host. Each fill from the space also authorizes a sync
of the member's private space with unset's notify endpoint (the one the graph worker, until N14, uses for inboxes, with a token
made for that space). When the host reports a change, `notifySpaceUpdate` drops the copy, and the next notice reads
the space again. A dropped copy leaves a one-minute fence, so a read that started before the drop can't fill it with
the old settings. A save also registers. A registration lasts as long as its sync credential; the host's first notice after it lapses
(`registrationExpired`) also drops the copy, and the next read registers again. Without `SPACE_NOTIFY_KEY`, an
outside change reaches delivery when the copy expires.

## Routes

| Route                             | Needs                            | Does                                                                                              |
| --------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /me/notification-settings`   | `account` `read_notifications`   | Lists the senders with `show`, `badge` and `locked`; a plugin also carries its name and title.    |
| `PATCH /me/notification-settings` | `account` `manage_notifications` | `{ changes: [{ source, show?, badge? }] }`. Security or a sender not listed is `invalid_request`. |

A sign-in from before the private space permission can read the senders but can't save: `PATCH` answers
`scope_missing`. Settings > Notifications then says a fresh sign-in is needed and offers "Sign in again"
(`/login/again`), which asks the account's server for the new permission and comes back to the page.
