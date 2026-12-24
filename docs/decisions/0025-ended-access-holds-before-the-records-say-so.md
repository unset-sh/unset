# 0025. Access a member ended is gone before the records say so

Status: proposed. Date: 2026-12-22.

## Context

Who follows whom, who is a friend and who was chosen is kept in members' own spaces, on their data servers. Ending one
of these takes several writes, often on two servers, and any of them can be away. A space host asks its member list only
when it gives out a credential, so a reader who has one goes on reading. An answer that is being put together when the
member ends something can also still carry what that person may no longer see.

## Decision

We will record what a member ends in Postgres, in `app.access_ended`, before any other write and before waiting for a
lock. A row holds the member who asked, the person it is about, what was ended, a version, when it was asked and its
state. The records stay the only place that says who is connected. The same table holds a second kind of row, a note that
someone is being put on a list which has not been checked since.

- **It only takes access away.** While a row stands, the person gets nothing through that relationship, whatever the
  member lists say. No row, state or retry gives access.
- **One transaction.** The row, a visit by the graph job and a new version of each page it closes are written together.
  A process that dies right after leaves work that is found.
- **Answers under way are looked at again.** The new page version is the one a change to fewer people leaves
  ([0023](0023-a-pending-change-only-removes-access.md)), and stays when the row is gone. A page or picture read before
  it is read once more.
- **A credential serves one page.** Unset asks the space host anew for each page someone else shares.
- **An ending ends on evidence, never on age.** Its row goes once the records are seen to say the same.
- **The newest ask wins, also when it is finished.** Letting someone in again first finishes what was ended before. The
  order of two asks does not rest on the row, which goes: each ask gives the member who made it a new version that stays.
  When it changed after someone was to be let in, nobody is. An erasure of either account counts as well, and so does
  coming back after one.
- **An addition that lost has to be asked again.** The member sees that it could not be done and to try again. Unset does
  not repeat it by itself, because it cannot know that the addition is still wanted after the ending.
- **A list is noted before it is written, and checked after.** One function puts people on lists. It compares the versions
  and writes the note in one transaction, then writes to the list, and forgets the note once neither person ended it
  meanwhile. An ending marks the note of the same two people, and from then on that list counts for nothing. A process
  that dies in between leaves the note, and the graph job looks at the list: it takes off someone who is not wanted there
  by both people's records, and never adds anyone. Apart from the note, a visit compares the member's friends list with
  their own friend records and mends it both ways: a friendship both accepted and nobody ended belongs on the list.
- **A write that was not answered may still land.** A PDS goes on with a write whose sender is gone, and tells nobody. So
  the note of a write that got no answer, or was sent twice, stays, and an ending of it keeps that person out, while the
  list is looked at after 45 seconds, ten minutes and a day. After the look at a day the note is forgotten, once that
  look has succeeded.
- **Another app may have changed it.** Which record the member means is read before the row is written, for at most two
  seconds, and kept in it. When any try finds another one, whatever its date, that record stays, the row is marked as a
  conflict and keeps the person out, and only letting them in again ends it. A choice that is older than the ending, is
  refused or fails leaves it as it was, and so does a no to a request of theirs. When it could not be read in time, a
  record made after the ask counts as another.
- **A no after an unfinished yes is an ending too.** A request stays listed while an approval of it could not be finished.
  Declining it then, or while the member's server is away, is recorded like the end of a friendship, marked as a no, and
  finished the same way. It takes back what the approval wrote, wins over the graph job, and leaves what an earlier ending
  waits for, and the member's own request, as they were. The other person's app is told of an end only when the approval
  had reached the member's friend record, which comes before anything else tells them of it. Otherwise it is a no like any
  other.
- **A notice is given up after seven days.** When the other person's server has not answered for that long, unset stops
  telling them. The list is right by then, and the row still ends on what the records say.
- **A block is more than one ending.** The block and the end of the member's own follow and friendship are recorded
  together. An unblock first finishes the block, another app's too, then removes it and brings nothing back.
- **Losing the grant keeps it.** The member is asked to sign in again as for any other write, and the row is finished once they have.
- **The member is told what is true.** When their data server does not answer, unset says that it holds and that the
  server is still to be told, not that it failed.
- **It fails closed.** When the table cannot be read, nothing shared with fewer people is shown.

The row is personal data about both. Erasing the account of the member who asked deletes it. Erasing the other person's
leaves what was taken from them: without it they could come back before the member's own lists have changed, and be let
in. That row holds both DIDs, what was ended and when, and goes once the member's lists say it. What only puts someone
on a list, or waits for the erased person's own records, goes with either account. The export names only what the member asked for,
and nothing tells the other person that a row exists: to someone blocked, a new follow or request looks sent.

## Consequences

Postgres does more, the data servers hardly any. Counted on PDS 0.6.0 with transaction statements included, a follow takes
31 statements where it took 10, taking a follower off 23 where it took 10, and a view of a page by someone else 16 where
it took 12. The requests to data servers stay at 12 for a follow and 5 for taking a follower off. A page view takes 13;
it took 11 when the credential of a view within the last ten seconds was used again. An unfollow and the end of a
friendship read the record they mean once more.

Ending something still needs Postgres. When it does not answer, the member is told that nothing was done.

Erasing the other account drops a removal that was not finished, so their entry can stay on the member's own list. That
account has nothing at unset to read with; if it joins again, it is on the list until the member takes it off.

An older API image does not know the table. A rollback first finishes the rows
([staging guide](../../deploy/environments/staging/README.md)).

When either of two people ends anything, with anyone, between the start of a step that lets the other in and its note,
that step fails and has to be asked again. A version for each pair would avoid it, but would keep for good who once ended
something with whom.

Inside unset a list that is not checked shows nobody anything once the relationship ended. Another app that reads the space
itself asks only the space host. When the process died just then, that app can be let in until the graph job has looked:
about a minute, and longer while the owner's data server is away or the owner has to sign in again. A
credential it got by then works until it expires, ten minutes after it was given on PDS 0.6.0.

A note does end on age, after its last look. On PDS 0.6.0 a write has its sign-in checked first, Node then waits five minutes at
most for the rest of the request, and a busy database is tried for five seconds. Ten minutes covers all of that; the day is
for a server that stood still in the middle of a write. One that stands still for longer, and then finishes it, puts the
person back on the list, and here too they are let in if the records say so as well: always for the people chosen, which
have no other record. Until a look has found a write that landed late, another app that reads the space can be let in, so
at most about a day.

One gap is left. A space's `deleteRecord`, `putRecord` and `applyWrites` take no condition on PDS 0.6.0, so a follow that
another app makes between our last read and our delete is deleted with the old one. The member then does not follow, and
can again. A friendship replaced in that moment is written over in the same way.

## Alternatives considered

- **Write to the data server first, as before.** While it is away nothing is ended, although the member asked. Rejected.
- **Keep the relationships in Postgres.** They are the members' own private data
  ([spaces](../protocol/spaces.md)). Rejected.
- **A shorter life for the reader's credential.** The person still reads until it is over. Rejected.
- **Let rows expire.** The access would come back by itself. Rejected.

## Revisit when

Space hosts can withdraw a credential they gave out, or a space's writes take a condition on the record they replace.

## Sources

- [AT Protocol spaces](https://atproto.com/guides/spaces) and [what unset depends on](../protocol/spaces.md).
- `@atproto/pds` 0.6.0 and its `@atproto/xrpc-server`: `createHandlerInternal` ends only reads when the caller is gone, and
  `retrySqlite` gives up after five seconds. Node.js:
  [`server.requestTimeout`](https://nodejs.org/docs/latest-v24.x/api/http.html#serverrequesttimeout), five minutes.
- [`access-removal.check.ts`](../../apps/api/src/wiring/access-removal.check.ts), which shows this on two real PDS, with a
  stopped server and a killed process, and each case without its protection.
- PostgreSQL: [transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html), for the row, the visit
  and the versions in one commit.
