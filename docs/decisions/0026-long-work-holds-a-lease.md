# 0026. A lease where late writes are refused, a held lock elsewhere

Status: proposed. Date: 2026-12-22.

## Context

Saving a page, renewing a sign-in or erasing an account may have only one process at work for a member. Each took a lock
in Postgres that lives as long as its connection, so it kept that connection while it waited for the member's server.
Each API copy had two to four of them for each kind of work. One server that answers slowly, or a few members who save
at once, used them up, and everyone after them waited or was told to try again.

A **lease** needs no connection: it is a row in `app.work_lease` with an end by Postgres's clock, renewed while the work
runs (`libs/postgres/work-lease.ts`). But it ends when its process sleeps, and the process may wake between its last
question and its write. A held lock stays with a sleeping process, so nobody else begins until the late write has landed
or its connection is gone. Where the target cannot refuse a late write, the held lock is therefore the stronger one: a
late unblock, or a late addition to a list, would give access back that the member has just taken away.

## Decision

**Work takes a lease only if whatever it writes to refuses a late write. All other work keeps a held lock.** Callers that
exclude each other always use the same one.

| Write                                                  | Held           | What stops a late write                                                                                                       | What is left                                                                                             |
| ------------------------------------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Public page, cards, profile and look                   | lease          | `swapCommit`, or the version of the record that was read                                                                      | nothing                                                                                                  |
| Private page and the audiences' copies, with the fence | lease          | the fence ([0024](0024-a-fence-orders-writes-to-a-members-spaces.md))                                                         | another app that writes without ending it                                                                |
| The same, for a sign-in that may not write the fence   | lease and lock | the lock: nobody else reads the page before the write has landed                                                              | a connection that goes while the process sleeps                                                          |
| A change to fewer people, in Postgres                  | lease          | begun in one transaction with the look at the lease, or for the whole page without it; each step names the version it follows | nothing                                                                                                  |
| A page's level                                         | lease          | in Postgres, the time the page was read                                                                                       | nothing                                                                                                  |
| A stored sign-in or community grant, renewed           | lease          | the version that was read                                                                                                     | nothing                                                                                                  |
| Sign-in, last sign-out                                 | lease          | the version of the token set it read; Postgres stores none and makes no session while a deletion is on record                 | nothing                                                                                                  |
| Account deletion                                       | lease          | it names its user, whom nobody can sign in as once it is on record; its start and the end of the grant name what they read    | one request already on its way, see below                                                                |
| A member's rows, and the end of an erasure             | lease          | the exact erasure the work began with, checked in the same transaction                                                        | nothing                                                                                                  |
| Community grants an erasure ends                       | lease          | the exact erasure the work began with, checked in the same transaction                                                        | nothing                                                                                                  |
| What plugins stored, after an erasure                  | lease          | the version of the stored copy                                                                                                | nothing                                                                                                  |
| The user of an abandoned sign-up                       | lease          | deleted only if still abandoned, with their rows locked                                                                       | a sign-in made just before can be ended again                                                            |
| Follows, friends, blocks, lists, preferences           | lock           | the lock                                                                                                                      | a connection that goes while the process sleeps                                                          |
| A community's tab                                      | lock           | the lock                                                                                                                      | the same                                                                                                 |
| Notification settings, bookmarks, plugin data          | lock           | the lock                                                                                                                      | the same                                                                                                 |
| A plugin's install, change and removal                 | lease          | the version of the installation, the fence, and the version of the stored copy                                                | a deletion of kept values that its member asked for, begun just as a newer choice to keep them was saved |
| A deletion on request, and a cancel of the request     | lease          | each names the exact request it read, and a deletion marks it before anything is deleted                                      | nothing                                                                                                  |
| Ways to confirm, chat's ignore list                    | lock           | the lock                                                                                                                      | the same                                                                                                 |

- **Every write still asks last,** under either one. `page-lease.ts` refuses a write outside a turn. For a member's server
  the question comes in the fetch the OAuth library sends with, after any token renewal and again when it sends a request
  a second time (`write-check.ts`). A refresh token is spent only after the same question about its lease.
- **No clear answer means no.** After a lost connection or a failover, Postgres is asked again, and only a yes counts.
- **`lease.within`** locks and checks the lease's own row in the transaction that writes, so nobody can take the lease
  before that write is committed. It is for our own tables only and never spans a call to another server.
- **One mechanism on both sides of a sign-in** (`createSignInTurn`). A sign-in from its callback to its session, a last
  sign-out and a deletion with its retries take the same lease as a renewal, for up to five minutes. They took a held lock
  too while a deletion that woke late could still delete the user of a member who was back. Now the record of a deletion
  names its user, Postgres refuses that user a session and a grant from then on, and a new sign-up is another user. The
  start of a deletion is refused once the account is another user's.
- **What a deletion that slept can still do.** Clearing the member's records asks for its lease, and whether the account is
  still theirs, right before each request. One request that has left can delete records the member asked to delete, also one
  they saved again in those seconds. The lock did not prevent that either: their other browsers save pages without it.
- **A sign-in from before the fence** saves nothing in a space (decision 0024). Its turn takes the page's lock inside its lease,
  before anything is read. A turn that can write the fence first waits until nobody holds that lock. That matters only
  beside an API copy that still saves without the fence, so the lock can go once none runs.
- **A page that stays busy** for five seconds answers 503 `busy` with `Retry-After`, and so does any request whose turn
  does not come in time. The member reads that another change is being saved, never that their server is away.
- **Order:** the page first, then the sign-in, then the erasure. No page work starts inside a sign-in and waits for it.

## Consequences

**API copies from before and after this change must not run together.** One asks for a lock where the other asks for a
lease, and neither sees the other. There is no code that takes both. The API's manifest names the way its copies take
turns, and the K3s deployment stops the running copies first when that name changes, in either direction. On Coolify this
is done by hand ([staging](../../deploy/environments/staging/README.md#verify-and-recover)).

A held lock is on a number, 64 bits of SHA-256 over the kind of work and its key. Postgres's own `hashtext` gives 32
bits: anyone can find a `did:web` with another member's number in minutes, and a slow server of theirs would then hold
that member's work up. The way the number is made is part of the way copies take turns, so changing it changes the name
in the manifest too.

Each lock costs a connection for as long as the member's server takes. The pools are small and separate by what the work
waits on: a member's server, the chat server, or only our own stores. A lock that is taken inside another never comes from
the same pool, so no two wait for each other's connection (`libs/postgres/create.ts`). None of it holds up a sign-in, a
sign-out, the deletion of an account, the install or removal of a plugin, or a saved page that has the fence: those hold a
lease.

Follows, friends, blocks, lists, preferences, bookmarks and community tabs share their places so that slow servers do not
hold up everyone (`apps/api/src/wiring/member-turns.ts`):

- **A change has 20 seconds,** counted once, from where its request comes in. Everything it waits for gets the smaller of
  its own limit and what is left of them: its calls and their tries, a connection, and the same member's lock in another
  API copy. Then every request it has open ends, and it fails. Work that goes on after the answer, such as a notice,
  has its own 20 seconds. A visit of the graph job has five minutes instead, since a member may have many records, and its requests end
  as soon as the job is stopped.
- **A server that is not ours has one place at a time** in each pool, whether it is the member's or that of the person
  they follow. Ours is the one in `SIGN_UP_SERVER`; without that setting no server has a share. Servers nobody can name
  count as one. The graph job counts its visits apart from the requests.
- **The last places are kept.** In the pool for follows and blocks, one is for blocks and removals, wherever the member's
  server is, and for anything else members on other servers leave one more. In the other pool they leave one, and so does a community's tab. The graph job always leaves
  one, and two for a member on another server.
- **Who gets no place in three seconds is told `busy`,** and nothing was changed. The three seconds are the wait for a
  connection alone, not for the same member's other changes, which may take longer. A block or removal is on record by then
  and holds in unset; the graph job finishes it. A visit of the job waits ten seconds and is made again later.

A removal does its own part first. Where the other person's server is not ours, that is a turn by itself, which asks
nobody but the member's own server and may have the last place. What the other server has to do comes in a turn after
it, which counts for that server and leaves the last place to others. Each thing it asks there may take three seconds,
and the graph job, which gives it more, does what is left, also when there was no place. Before the first turn unset
looks up for half a second at most where the other person is; not knowing counts as not ours.

These places are counted in each API copy, and nothing adds them up: with two copies a slow server can have two at a time
in each pool.

So members on one other server take turns in each API copy, also when that server is well, and at most one member on
another server at a time follows or befriends someone there. Both pools can grow if that is felt.

A page saved with a sign-in from before the fence keeps a connection of the second pool for all of its change, for up to
five minutes, and waits up to 20 seconds for it. It leaves one place, but a few of them on slow servers still make
bookmarks and preferences of members on other servers `busy`, until those members have signed in again.

One API copy may open 20 connections as `backend`, and that role may hold 112. During a rollout two copies that are
stopping may live on beside two new ones, and those four may open 80. Kubernetes does not count a copy that is
stopping and promises no time by which it has gone, so `minReadySeconds`, longer than the grace period, only makes four
at once rare. A new copy is not ready until it could open all its connections once. On Coolify one copy runs, and
Compose stops it before it starts the next. Another pool needs a higher limit first. Leases share one pool of three,
and nothing may keep one of those. Twenty members who each closed a page of thirty cards at once, on a server that took
300 ms for each call, all succeeded in about twenty seconds, with four connections for queries as with ten.
[0017](0017-packages-db-is-the-database-home.md) names four pools for each API process; these come on top, within the
budgets of both environments that `scripts/staging-connection-budget.test.ts` checks.

A held lock ends when its connection does, for example at a failover. A process that sleeps through that and wakes
between its question and its write can still land it late. The graph job reads and repairs follows, friends and blocks at
its next visit; a tab or a preference stays so until someone saves it again.

A member who goes from a sign-in that can write the fence to one that cannot, which only an older release can cause, is
not covered between the two.

A process that is killed keeps its members' leases for up to 15 seconds; its locks go with its connections. A save meanwhile answers `busy`,
and a request that needs the sign-in waits up to 10 seconds and then hears "try again". Jobs wait 20 seconds, so they
outlast it.

A page's turn lasts at most five minutes, for a request and for the page job. A change to fewer people that is not through
by then is on record, holds, and goes on in the job's next turn. Until the job has moved the last card, other apps can
still read it in the member's repo.

Each read of a stored sign-in costs two small writes in Postgres, and each write to a member's server one more question.
Postgres keeps a member's identifier in a lease row for one to two hours after the work. The privacy notice says so.

## Alternatives considered

- **Leases for everything.** It frees the most connections. A process that sleeps at the wrong moment could then undo a
  block or take someone back onto a list.
- **A held lock for sign-ins and deletions, with a share for each server.** Three members on three slow servers would
  still have kept everyone else from signing in, or the work would have needed a hard end in the middle of a deletion.
- **More connections for the old lock.** It moves the limit and costs Postgres memory for work that only waits.
- **Locks in Valkey.** Losing it must cost time and never work ([jobs](../../apps/api/docs/libs.md)), and it has no
  transaction with the rows the work writes.
- **One connection that holds every lock.** Losing it ends the work of every member at once.
- **Both for every caller during one release.** It would make a rolling restart safe, with an order of four locks to get
  right. A minute without the API is cheaper on staging.

## Revisit when

A member's server or the group host can check a version on writes to spaces and member lists: that work can then take a
lease. Or two versions of the API must run side by side during a release.

## Sources

- [PostgreSQL 18, explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS) and
  [INSERT … ON CONFLICT](https://www.postgresql.org/docs/18/sql-insert.html).
- `@atproto/oauth-client` 0.11.1, `dist/oauth-session.js` and `dist/fetch-dpop.js`: when a token is renewed and a request
  sent again.
- `@atproto/pds` 0.6.0, `com.atproto.repo.applyWrites` (`swapCommit`) and `com.atproto.space.applyWrites`.
- Tried on a real PDS: `apps/api/src/wiring/page-turns.check.ts`. Processes that sleep at the wrong moment:
  `apps/api/src/wiring/paused-writes.integration.test.ts` and `apps/api/src/libs/postgres/work-lease.integration.test.ts`.
