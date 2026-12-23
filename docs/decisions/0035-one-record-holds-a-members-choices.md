# 0035. One record holds a member's choices

Status: proposed. Date: 2026-12-23.

## Context

A member's private choices were two records in their private space, `sh.unset.actor.preferences` and
`sh.unset.notification.settings`, each with its own lock and its own way to change it. Every app that acts for a member
has to read them, and each record type is one more that the member is asked to allow. Neither lexicon is published, and
staging is reset once before members come, so their shape can still change without a cost to anyone.

A space write replaces a whole record and takes no `swapRecord` (`com.atproto.space.putRecord`, `@atproto/pds` 0.6.4).
With one record, two saves that know nothing of each other could each write back what they read, and lose the other's.

## Decision

We will keep all of them in one record, `sh.unset.preferences` with the key `self`, in the private space.

- **Sections, all optional:** `appearance`, `privacy`, `content`, `search` and `notifications`. A section or field left
  out means its default; for the theme and the language that is the system's. What we do not know is kept.
- **One turn for the record, not for a section.** Every save takes the same lock (`wiring/preferences-record.ts`) around
  its read, change and write. A process that was paused or lost the lock writes nothing more
  ([0026](0026-long-work-holds-a-lease.md)).
- **A save says only what it changes, and what the member was shown for it.** It is refused only when that same choice is
  another one by now, and not yet the one asked for. A picture label and a sender are each a choice of their own.
- **Absent is the default, broken is not.** A section or choice that is not of its kind, or over the lexicon's limits, reads as the strictest choice,
  and saving something else keeps it that strict. Broken notification choices count as a read that failed: the ones last
  read stand, or notices wait, and the member's next save there puts the section right from them.
- **A save can't both set and reset a choice.** It is refused.
- **A choice stays the member's when it equals the default,** until a reset takes it out of the record.

The lock may be taken by work that holds a graph lock, since a notice reads the settings of whom it is for. Work that
holds it never asks for a graph lock.

A save that changes whether follows or friends are public takes the member's graph lock first and this one inside it, and
stops when it loses either. Whoever publishes holds the graph lock from reading the choice to the last copy, so no copy is
sent by a choice that such a save has replaced. Publishing itself comes after the save, under the graph lock again, and
reads the record again. Every other save takes this lock alone. It has its connections from another pool than the graph lock, so that work holding all of those
can still have it.

## Consequences

There is one record type to allow, export and delete. The space host reports any change in the private space, so saving a
theme leaves the notification choices to be read again, as a change of any record there did before
([0031](0031-the-inbox-reads-what-a-member-hides-from-postgres.md)).

Another app that writes back a record it read a while ago can still undo a choice made since. Nothing on the server
prevents that today, as before.

The two old lexicons are removed, with no code that reads them: a member of staging chooses again after the reset.
Records of the old types that the reset leaves in a private space stay there. A new sign-in may read them but not delete
them, since the space's permission no longer names them, and it may not delete the space either; so deleting an account
does not remove them. The reset therefore has to empty the test members' spaces on their data server too.

A public copy already on its way when a process loses its lock can still arrive, as any write can
([0026](0026-long-work-holds-a-lease.md)). The next visit of the graph job takes it away.

The theme in Settings > Appearance is still kept in the browser alone, and nothing writes `appearance` yet.

## Alternatives considered

- **Keep two records.** No save could lose the other's, but members would allow both, and every app would read both.
  Rejected.
- **One record with a lock for each section.** The record is written whole, so one section would be lost. Rejected.
- **Use the graph lock for it.** A notice to someone reads their settings while the sender's graph lock is held. Two people
  who tell each other would each wait for the other. Rejected.
- **Read the old records until the new one is there.** It keeps staging's choices, for code that goes a week later.
  Rejected.

## Sources

- AT Protocol: [lexicon evolution](https://atproto.com/specs/lexicon#lexicon-evolution) and
  [spaces](https://atproto.com/guides/spaces).
- [Notification settings](../protocol/notification-settings.md).
