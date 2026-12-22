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
state. The records stay the only place that says who is connected.

- **It only takes access away.** While a row stands, the person gets nothing through that relationship, whatever the
  member lists say. No row, state or retry gives access.
- **One transaction.** The row, a visit by the graph job and a new version of each page it closes are written together.
  A process that dies right after leaves work that is found.
- **Answers under way are looked at again.** The new page version is the one a change to fewer people leaves
  ([0023](0023-a-pending-change-only-removes-access.md)), and stays when the row is gone. A page or picture read before
  it is read once more.
- **A credential serves one page.** Unset asks the space host anew for each page someone else shares.
- **A row ends on evidence, never on age.** It goes once the records are seen to say the same.
- **The newest ask wins, also when it is finished.** Letting someone in again first finishes what was ended before. The
  order of two asks does not rest on the row, which goes: each ask gives the member who made it a new version that stays.
  When it changed after someone was to be let in, nobody is.
- **Another app may have changed it.** When any try finds that a record was made anew since, the record stays, the row
  is marked as a conflict and keeps the person out, and only the member's next choice ends it.
- **A block is more than one ending.** The block and the end of the member's own follow and friendship are recorded
  together. What a block hides, and what an unblock brings back, stay as they were.
- **Losing the grant keeps it.** The member is asked to sign in again as for any other write, and the row is finished once they have.
- **The member is told what is true.** When their data server does not answer, unset says that it holds and that the
  server is still to be told, not that it failed.
- **It fails closed.** When the table cannot be read, nothing shared with fewer people is shown.

The row is personal data about both. Erasing either account deletes it. The export names only what the member asked for,
and nothing tells the other person that a row exists: to someone blocked, a new follow or request looks sent.

## Consequences

Each read of a page by someone else costs one more indexed query, and each of its audience pages one more request for a
credential.

Ending something still needs Postgres. When it does not answer, the member is told that nothing was done.

Erasing the other account drops a removal that was not finished, so their entry can stay on the member's own list. That
account has nothing at unset to read with; if it joins again, it is on the list until the member takes it off.

An older API image does not know the table. A rollback first finishes the rows
([staging guide](../../deploy/environments/staging/README.md)).

When either of two people ends anything, with anyone, in the moment one of them lets the other in, that step fails and
has to be asked again. A version for each pair would avoid it, but would keep for good who once ended something with whom.

## Alternatives considered

- **Write to the data server first, as before.** While it is away nothing is ended, although the member asked. Rejected.
- **Keep the relationships in Postgres.** They are the members' own private data
  ([spaces](../protocol/spaces.md)). Rejected.
- **A shorter life for the reader's credential.** The person still reads until it is over. Rejected.
- **Let rows expire.** The access would come back by itself. Rejected.

## Revisit when

Space hosts can withdraw a credential they gave out.

## Sources

- [AT Protocol spaces](https://atproto.com/guides/spaces) and [what unset depends on](../protocol/spaces.md).
- PostgreSQL: [transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html), for the row, the visit
  and the versions in one commit.
