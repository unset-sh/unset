# 0031. The inbox reads what a member hides from Postgres

Status: proposed. Date: 2026-12-22.

## Context

Which senders a member hides is one record in their private space, on their own data server. It decides what their inbox
lists and what the bell counts. The API kept a copy in the cache and asked it once, as a notice was sent. A sender hidden
after that moment stayed listed, a notice on its way was still stored, and settings that could not be read counted as
nothing hidden. A cache may also lose any copy at any time, and then the data server decides again whether it answers.

## Decision

We will keep the choices as last read in Postgres, one row for each member (`app.notification_choices`), and the inbox
will read them in the same statement that lists, counts, marks or dismisses its entries.

- **The record stays the truth.** The row is what was last read of it, plus the senders hidden since that the record does
  not say yet. It is read again after an hour, or when the space host says that it changed.
- **Hiding holds first.** The sender is put in the row before the data server is asked. While that server is away the
  member is told that it is hidden here and not saved there, and it is saved once the server answers.
- **Everything else waits for the data server.** Showing a sender again, or counting it again, holds once it is saved.
- **A failed read changes nothing.** While nothing says that the record changed, the choices last read stand, however
  old. After a failure the server is left alone for a minute. Choices that are there but not of their kind count as a
  failed read, never as nothing hidden.
- **Never read, or not since a change, means not known.** Then notices are stored and wait: they are not listed, not
  counted and not marked seen, and the inbox says that some are waiting. That goes for the ones already there too, since
  their sender may be hidden by now, and for one from a sender that the old choices hide, who may be shown by now. All of
  it is decided once the record is read. Senders hidden here stay hidden, and security is always listed.
- **A choice is what the member chose.** It stays in the record when it equals the default, and a reset takes it away.

The row is personal data. It goes with the account, and the export names each choice.

## Consequences

The space host says that something in the member's private space changed, not what. So any change there, one that unset
wrote included, leaves the choices unknown until the next read, which the next list or notice asks for. If the member's
server goes away just then, their inbox shows only security until it answers.

The choices are read on every list and bell, in one statement with the entries. On one machine with 200 entries and 101
choices each, a list took 1.3 ms at the median, as before, and the row alone 0.5 ms where the cache took 0.3 ms. After
hiding a sender on one connection pool, none of 1,000 lists on another still showed it.

A member who signed in before unset asked for their private space has no choices that can be read, so their notices wait
until they sign in again. The settings page offers that.

A notice from a sender known to be hidden is not stored. The transaction that stores a notice looks at the row and keeps
a share lock on it until it ends, so hiding a sender waits for a notice being stored, and the next one finds it hidden.
Entries stored before are kept and hidden, and come back when
the sender is shown again.

## Alternatives considered

- **Keep the copy in the cache and ask it on every list.** Hiding would hold at once, but a restart of the cache loses what
  was hidden and not saved yet. Rejected.
- **Read the data server on every list.** The bell is on every page, and the server can be slow or away. Rejected.
- **Let the last choices stand after a change too.** The inbox would stay full while the server is away, but list a sender
  the member hid in another app for as long as that lasts. Rejected.
- **Count unreadable settings as nothing hidden.** A member who hid a sender would hear from it when their server is away.
  Rejected.

## Sources

- [Notification settings](../protocol/notification-settings.md) and [AT Protocol spaces](https://atproto.com/guides/spaces).
- PostgreSQL: [read committed](https://www.postgresql.org/docs/18/transaction-iso.html#XACT-READ-COMMITTED): a statement
  sees what was committed before it began.
