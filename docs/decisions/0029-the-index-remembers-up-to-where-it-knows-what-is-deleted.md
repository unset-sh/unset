# 0029. The index remembers up to where it knows what is deleted

Status: proposed. Date: 2026-12-23.

## Context

The index holds copies of members' public records, and Tap tells it what changed. Tap can send an older write after a
newer delete: it keeps acknowledgements in batches, so it repeats up to ten seconds of them after it was killed, and
when it reads a whole repo anew it sends what it finds there under new numbers, without comparing revisions and without
the deletes. A delete removes the row, and with it the revision that says an older write is old. So a deleted record
could be public again, for good where its delete is not sent again.

## Decision

We will keep one revision for each account in `appview.deletion`: that of the last delete the index knows of.

- **It only rises.** A delete raises it to its own revision, also when the record is not there. So does a comparison
  that removes a record, and a PDS that says a record is gone, to the revision the repo was at then, and an account its
  host deleted, to that of its newest record.
- **An older write that would add a record is stored unseen.** One at or below that revision is marked `unconfirmed`,
  and every reader of the index takes it for missing. The account is noted in the same transaction and its PDS is
  asked. The same record there shows it, unless the PDS is behind the last delete itself. Only the PDS's word that there is none deletes it. Another version leaves it
  unseen, since that one may be for fewer people.
- **A record that is shown stays so** when the same version comes again. With other content it waits like a new one.
- **A member who came back** has no revision left, and Tap may still hold old writes of theirs. A record it adds waits
  too, until Tap was told to read their repo anew (`appview.left_repo`), and after that when it is older than that moment.
  A revision holds its time, by the clock of the member's PDS, which may be 5 seconds ahead of ours. Once Tap follows the
  repo again, the revision it has read it up to is kept as if it were that of a delete.
- **An earlier state only takes away.** A PDS can answer with an earlier state of a repo than what is known, by a record's
  revision or that of the last delete, because the repo was put back or because it answers from an old copy. A record it
  lacks goes and a page it has for fewer people is held to that. It confirms nothing and opens nothing, however often or
  long it is seen. A main page it lacks stays, seen or not, as no page reads as public, and a visit takes no page from it
  while the index has one that waits.
- **An answer is of one PDS and one revision.** The repo's revision is read before and after the records, at the same
  address. Where either differs, the answer is thrown away.
- **It names no record.** No key, content or identifier of what was deleted is kept.
- **It goes with the member's erasure.**
- **One at a time.** Writes, each step of a comparison, each answer of a PDS and the erasure of an account take the same
  lock. An answer counts only while nothing has come in for the account since the PDS was asked.
- **Every reader does this.** There is no way to read without it.

## Consequences

- The revision shows roughly when the member last deleted something. The data list says so.
- A record written in the same commit as a delete waits for one look at the PDS, some 5 to 15 seconds, when the delete came
  in first. A page that needs
  it meanwhile asks the PDS, and search does not find it. A first read of a repo asks for nothing.
- A PDS whose clock is further ahead can have an old write of a member who came back taken for a new one.
- While a PDS is away, such a record stays unseen in the index.
- A repo that really was put back stays unseen or closed here as far as its state is older, until the member writes
  again, or an operator says so for that account (apps/api/docs/libs.md). What was closed or deleted here stays hidden
  after that too, until its member chooses (apps/api/docs/domains.md).
- An unseen page can close the member's page, never open it: when their PDS does not answer, the page job holds the page to
  the narrower of the recorded level and the index's.
- The API's login may show a marked record through one database function. The database takes the API's word for what the
  PDS said.
- The revision has no expiry: without it an old write would be shown again.
- An API that does not know `unconfirmed` shows what is marked. So the older API is gone before the indexer starts,
  and there is no way back to it without stopping the indexer and deleting those rows (deploy/README.md).
- A delete Tap never sent is not known this way. The comparison with every PDS finds it, where that is turned on.

## Alternatives considered

- **Tap's event numbers.** They tell what was sent before, not what is older: a record read anew has a new number. They
  also begin again, so that every new card then waited until Tap held nothing.
- **Holding the write back instead of storing it.** The PDS would have to be read for the content too, by a login that
  can write the index.
- **The highest revision handled for each account.** Also names no record, but a first read gives every record the same
  revision: 132 of 155 records would have been asked for.
- **A row for each deleted record.** Exact, but it keeps a list of what members deleted.
- **Only the daily comparison.** A deleted record could be public for up to a day.
- **Taking an earlier state for true once it was seen for some hours.** An old copy can last as long, two readings may
  be of different states, and a repo put back does not say that the member wants to publish again what they deleted.
- **Asking only below the revision, not at it.** Asks less, but relies on Tap never sending a create and a delete of one
  record at one revision.

## Revisit when

Tap reports every delete, never sends an older revision after a newer one, and keeps each acknowledgement before it sends
the next event.

## Sources

- atproto.com/specs/repository: a repo's revision only grows
- github.com/bluesky-social/indigo, `cmd/tap` at 4f47add4 (`outbox.go`, `resyncer.go`, `event_manager.go`), and issue 1561
