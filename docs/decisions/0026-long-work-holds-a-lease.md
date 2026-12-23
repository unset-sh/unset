# 0026. Work that waits on other servers holds a lease

Status: proposed. Date: 2026-12-22.

## Context

Saving a page, renewing a sign-in or erasing an account may have only one process at work for a member. Each took a lock
in Postgres that lives as long as its connection, so it kept that connection while it waited for the member's server.
Each API copy had two to four of them for each kind of work. One server that answers slowly, or a few members who save
at once, used them up, and everyone after them waited or was told to try again.

## Decision

Work that calls other servers will hold a **lease**: a row in `app.work_lease` with an end by Postgres's clock, renewed
while the work runs (`libs/postgres/work-lease.ts`). It uses a connection only for the moment of each question.

- **Who holds one:** a page or community tab, in requests and in the page job; a sign-in, a sign-out and each renewal of
  a sign-in or a community grant; changes to follows, friends, blocks and preferences, and the graph job; erasure.
- **Every write asks last.** `page-lease.ts` refuses a write outside a lease. For a member's server the question comes in
  the fetch the OAuth library sends with, after any token renewal and again when it sends a request a second time
  (`write-check.ts`). A refresh token is spent only after the same question about the sign-in lock.
- **No clear answer means no.** After a lost connection or a failover, Postgres is asked again, and only a yes counts.
- **A lease is not the last guard.** It ends when its process sleeps, and it cannot call back a request that has left. So
  each write also names a guard of its own:

  | Write                                                              | Its guard                                                                   |
  | ------------------------------------------------------------------ | --------------------------------------------------------------------------- |
  | Public page, cards, profile and look                               | `swapCommit`, or the version of the record that was read                    |
  | Private space and the audiences'                                   | the fence ([0024](0024-a-fence-orders-writes-to-a-members-spaces.md))       |
  | A stored sign-in or community grant                                | the version that was read                                                   |
  | A member's rows in an erasure                                      | the erasure is still on record, checked in the same transaction             |
  | A page's level and its unfinished changes, in Postgres and OpenFGA | none in the store: the page job reads the page again                        |
  | A community's tab                                                  | none: its host takes no swap. A save reads the tab inside its turn          |
  | Follows, friends, blocks, member lists, preferences                | none: the server has no check to name. The graph job reads and repairs them |
  | Chat account, revoked grant and user in an erasure                 | none: the member asked for them to go                                       |

- **A page that stays busy** for five seconds answers 503 `busy` with `Retry-After`. The member reads that another
  change is being saved, never that their server is away.
- **One pool** of four connections serves every lease. Nothing may hold one of them.
- **Order:** the page first, then the sign-in. No page work starts inside a sign-in and waits for it.

## Exceptions

These keep a lock that lives with its connection, each kind with a small pool of its own:

- **Writes that no guard protects and no job repairs:** notification settings, bookmarks, plugin data and installs, and
  account deletion requests. That lock stays with a process that sleeps; a lease would not. Each moves once its write has
  a guard.
- **Work in our own database only:** ways to confirm.
- **Chat's ignore list,** whose writes go to the chat server.

## Consequences

**Old and new API copies must not run together on the switch.** One asks for a lock, the other for a lease, and neither
sees the other. There is no code that takes both: the old copies stop before the new ones start
([staging](../../deploy/environments/staging/README.md#verify-and-recover)). The same holds for going back.

A process that is killed keeps its members' leases for up to 15 seconds. A save meanwhile answers `busy`, and a request
that needs the sign-in waits up to 10 seconds and then hears "try again". Jobs wait 20 seconds, so they outlast it.

Each read of a stored sign-in costs two small writes in Postgres, and each write to a member's server one more.

A process that sleeps for longer than its lease, exactly between its last question and a write without a guard, can
still put an older card on a community's tab, or an older follow, block or preference, over a newer one. The graph job puts follows, friends and blocks right at
its next visit; a tab or a preference stays so until someone saves it again.

Postgres keeps a member's identifier in a lease row for one to two hours after the work. The privacy notice says so.

[0017](0017-packages-db-is-the-database-home.md) names four pools for each API process. The kinds of lock above have
pools of their own, so there are more, within the budget that `scripts/staging-connection-budget.test.ts` checks.

## Alternatives considered

- **More connections for the old lock.** It moves the limit and costs Postgres memory for work that only waits.
- **Locks in Valkey.** Losing it must cost time and never work ([jobs](../../apps/api/docs/libs.md)), and it has no
  transaction with the rows the work writes.
- **One connection that holds every lock.** Losing it ends the work of every member at once.
- **Both locks for one release.** It would make a rolling restart safe, and it brings back the held connections for
  that release, with an order of four locks to get right. A minute without the API is cheaper on staging.

## Revisit when

A member's server or the group host can check a version on writes to spaces and member lists; or two versions of the API must run side by
side during a release.

## Sources

- [PostgreSQL 18, explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS) and
  [INSERT … ON CONFLICT](https://www.postgresql.org/docs/18/sql-insert.html).
- `@atproto/oauth-client` 0.11.1, `dist/oauth-session.js` and `dist/fetch-dpop.js`: when a token is renewed and a request
  sent again.
- `@atproto/pds` 0.6.0, `com.atproto.repo.applyWrites` (`swapCommit`) and `com.atproto.space.applyWrites`.
- Tried on a real PDS: `apps/api/src/wiring/page-turns.check.ts`.
