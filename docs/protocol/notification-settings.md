---
title: Notification settings
description: Which senders' notifications a member sees and counts on the bell, where that is kept, and how the inbox reads it.
params:
  doc_kind: reference
---

# Notification settings

Settings > Notifications lists everything that can send the member a notification. For each sender the member chooses
whether its notifications are shown, and whether they count on the bell.

## Senders

The list is built from what can send, not written by hand:

- **Security**: new sign-ins, changes to the member's Messages key, and a space of theirs that others could read
  ([spaces](spaces.md#a-spaces-rules-are-read-before-each-write)). Always shown and counted, and drawn locked
  (Alex, 2026-12-10). The record can't turn it off.
- **People**: follows and friend requests.
- **Communities**: requests to join a community the member admits people to, and being let into one. One "All
  communities" row, and one row for each community the member is in (`community:<group DID>`, from the group host's
  `getActorGroups`, up to a thousand), which follows the All communities row until changed. The community page's bell
  opens its row. Hiding a community here only keeps it out of the member's inbox: its requests still show on the
  community's Activity tab. If the group host can't list the member's communities, only the All communities row is
  drawn.
- **Each plugin the member installed that holds the notify grant**. A plugin that loses the grant leaves the list.
  Its page links to the plugin's permissions, where the grant itself is taken away. Hiding a plugin doesn't change
  its grant.

Up to a hundred senders with boxes are one page and one form. A longer list comes in pages of a hundred, in the same
order (`?at=<sender>` opens the page with that sender), and a save is of the page it is under. A hundred is what the API
takes in one save, and with every box ticked and the longest names it stays within the 32 KiB the route takes. Opening
another page with a choice not yet saved asks first; without scripts the page says to save before.

## The record

The member's choices are the `notifications` section of their one `sh.unset.preferences` record, with the key `self`
(`packages/lexicons/lexicons/sh/unset/preferences.json`), kept in their private space (`sh.unset.space.private`). The
other sections hold their other preferences ([decision 0035](../decisions/0035-one-record-holds-a-members-choices.md)).

- `sources` holds one entry for each sender the member chose about: `source` (`people`, `communities`,
  `community:<group DID>` or `plugin:<name>`), `show` and `badge`. A sender with no entry is shown and counted; a
  community with none follows the `communities` entry. An entry stays when it says what the default says, so a community
  keeps its own choice when the member changes All communities later. "Back to the default" on the page (`reset`) takes
  the entry away, and names the choice the page showed (`was`): if the member has made another one since, it answers
  `conflict` and the page shows that one.
- Readers keep the first entry for a sender and ignore entries they don't know.
- A save changes only the entries of the senders it names. Every other entry stays as it was written, those the API
  doesn't know included, and so do the other sections and fields it doesn't know. A save that would leave more than 500 entries, the lexicon's
  limit, is refused.
- A save sends only the senders changed on the page. The API reads the record, changes those entries and writes it back,
  holding the per-member lock that every save of the record takes, whatever its section. Space writes take no `swapRecord` (`com.atproto.space.putRecord` in `@atproto/pds` 0.6.4),
  so the record's CID is read again just before the write. When the record changed in between, the change is made over
  the new one; it answers `conflict` only when the same sender's choice is what changed. A save of another section by
  another form or copy of the API is never lost.
- Leaving a community drops that community's entry. Removing a plugin keeps its entry, so it is still hidden when
  installed again.

## How the inbox reads it

Postgres holds one row for each member, `app.notification_choices`: the choices as last read, and the senders hidden
since that the record does not say yet ([decision 0031](../decisions/0031-the-inbox-reads-what-a-member-hides-from-postgres.md)).
Listing, counting, dismissing and marking seen read it in the same statement as the entries.

- **Hiding a sender holds at once**, for entries already there and for a notice on its way. The row says so before the
  member's server is asked. If that server does not answer, the page says that the sender is hidden here and not saved
  yet, and it is saved with the next read that succeeds. If the server refuses, the save takes its own hiding back.
  Saves can cross, so the row keeps each hidden sender with the request that hid it:

  | Moment                                              | What happens to the hiding                                                                                                                       |
  | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
  | The request arrives                                 | Added; the sender is hidden while any request holds it                                                                                           |
  | A save that found it in the row succeeds            | Ends: that save wrote it, or a choice made after it                                                                                              |
  | A save that began before it succeeds                | Stays                                                                                                                                            |
  | Its own save has its turn, and a later one ended it | Not written; what else the request asked for is                                                                                                  |
  | Its own save is refused                             | Ends, and nothing another request holds                                                                                                          |
  | Its own save gets no answer                         | Stays, and no request can take it back any more                                                                                                  |
  | The list is full (500 senders)                      | One noted already stays and waits for room; other changes are saved without it. A new one is refused as `settings_full` while the server answers |

  When a save came counts, not when its turn did. One that would show a sender again is refused as changed meanwhile when
  a sender was hidden after it came, and the page then shows the present choices.

  When the space host reports a change while a save is under way, that save still ends its hidings, but the choices are
  not known until they are read again: the change may have come after what was saved.

  A save that finds a hiding whose own save is refused afterwards has written it already, so that sender stays hidden.

- **Every other change waits for the member's server.**
- A notice from a sender known to be hidden is not stored, and takes no earlier one's place. The transaction that would
  store it asks, holding the member's row, so a sender hidden while the notice was on its way is hidden for it too. A
  plugin is still answered `ok`, after its hourly count, so
  it can't learn the member's settings. Entries that were there before are kept, and are listed again when the sender is.
- A sender kept off the badge is listed, and the bell doesn't count it.
- **Choices that can't be read, or are not of their kind, leave the last ones standing**, unless the space host said that they may have changed.
  Until they are read after that, or were read once at all, every notice waits, the ones already there included: they
  aren't listed, counted or marked seen, and the inbox says that some are waiting (`waiting`). Nothing is lost: what the
  choices show is listed once they are read. Security is always listed, and a sender hidden here stays hidden.

The section is read whole or not at all: one entry that is broken or longer than the lexicon allows, or more than 500 of
them, and none is taken. The member's next save there then puts back what was last read, and keeps the entries for others
that can be read while there is room. With nothing read before, only hiding a sender works, and it is held here; everything else is
answered as if their server were away.

The record is read again when the last read is an hour old, when a sender hidden here is not saved yet, or when the
space host reports a change; after a read that failed, not for a minute. Notices that come together wait for one read in each API process. Each read also authorizes a sync of the
member's private space with unset's notify endpoint (the one inboxes use too, with a token made for that space). A
registration lasts as long as its sync credential; the host's first notice after it lapses (`registrationExpired`) counts
as a change, and the next read registers again. Sent with a token that has ended, after two to three days, it is refused;
by then the record is due to be read again anyway. Without `SPACE_NOTIFY_KEY`, a change made in another app is read within
the hour.

## One event, one notice

An event can be delivered more than once: a job runs again, or a record is read again. A sender that can name the event
gives its notice a `sourceKey`, the same each time and no other event's: a record's address and what the record calls
this attempt, such as `<record address>#<requestId>` for a friend request. The member is
then told of it once, whatever they did with the entry. `app.notification_event` keeps a digest of the key for 30 days.

| The event                                        | What the member sees                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| Arrives again: seen, dismissed or a day later    | Nothing new                                                                |
| Arrives while its sender is hidden               | Nothing, also once the sender is shown again                               |
| Is another one from the same person within a day | The day's entry stands for both                                            |
| Is taken back                                    | Its entry goes, unless the entry stands for another event that still holds |
| Is taken back before it arrives                  | Nothing, also when it arrives later                                        |
| Is a plugin's, over the plugin's hourly limit    | Nothing yet; it was not told, so it is when it comes again                 |

A plugin's notice for an event is known by its place among that run's notices, so running the event again repeats none.
Its own `dedupeKey` still replaces an earlier entry when a new event says something new.

Follows, friend requests and their acceptance are named that way (`modules/graph/types.ts`). Withdrawing or answering a
request takes back that one. A block takes back every follow, request and acceptance that either of the two was told of
the other, and one that was on its way meanwhile is taken back once it arrived. The same goes for one from someone the
member muted meanwhile.

Another app can write a request without an id, or with one that can't be a key. Withdrawing or answering that one takes
back what they were told of that person's requests up to the moment of the withdrawal or answer, and nothing later.

A notice without a `sourceKey` keeps only the limits: one entry a day for each person or community, and taking it back
takes the entries of that kind by that person up to then. Community notices are sent that way, each once, straight from
the request it tells of.

## Routes

| Route                             | Needs                            | Does                                                                                                                                            |
| --------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me/notification-settings`   | `account` `read_notifications`   | Lists the senders with `show`, `badge` and `locked`; `chosen` for the member's own choice, `saving` for one not saved yet. `old`: as last read. |
| `PATCH /me/notification-settings` | `account` `manage_notifications` | `{ changes: [{ source, show?, badge?, reset?, was? }] }`. Security, a sender not listed or a reset without `was` is `invalid_request`.          |

A sign-in from before the private space permission can't read or save them: both answer
`scope_missing`, and notices wait until the member signs in again. Settings > Notifications then says a fresh sign-in is needed and offers "Sign in again"
(`/login/again`), which asks the account's server for the new permission and comes back to the page.
