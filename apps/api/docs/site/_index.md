---
title: "Server"
description: "The unset.sh server: product operations, domain rules, the internal API and server integrations."
type: docs
cascade:
  type: docs
menus:
  main:
    weight: 110
params:
  doc_kind: overview
---

`apps/api` in [unset-sh/unset](https://github.com/unset-sh/unset) is the product's server, shared by the web app
and future clients. It holds the domain rules, the internal API, AT Protocol sign-in and the server image. The
database schema and its migrations live in `packages/db`.

The running API serves every operation of the product ([what exists today](https://github.com/unset-sh/unset/blob/staging/docs/current-status.md)).
Its callers are web and the chat door, on the internal network only.
Paths, status codes and the way each route wraps Better Auth are in
[How the server's routes answer](https://github.com/unset-sh/unset/blob/staging/apps/api/docs/api-conventions.md).

Further operations still move across from [Undefined6799/unset](https://github.com/Undefined6799/unset), which stays
read-only.

## How it is shaped

This is today's shape. The folders change step by step, and each stays until its row lands
([what changes, and when](https://github.com/unset-sh/unset/blob/staging/docs/current-status.md#rules-that-are-changing)).

`src/main.ts` builds each dependency once, through the area wiring in `src/wiring/`, and passes it in. Domain code depends on ports it defines. Postgres,
Better Auth and AT Protocol stay in `src/libs/`.

HTTP is Elysia, one feature to a folder under `src/modules/`: the controller, its schemas, and the port it calls.
`src/app.ts` mounts those groups. A refusal is a problem document on every route, including a body
that fails its schema and a path that matches nothing.

Product queries use Bun's SQL client, with the connection given in code. Better Auth's tables use a separate
Postgres role and their own Bun SQL pool through Drizzle. Every authorization check goes through `may()` in `src/shared/authz`,
and a check that does not answer is refused.

## AT Protocol adapter

AT Protocol OAuth, and reads and writes on the member's personal data server, go through
`src/libs/atproto/`. Outbound response bodies on that fetch are size-capped. The composition root passes
the egress guard's `libraryFetch` into `createOAuthClient`, which wraps it with
[`boundMemberFetch`](https://github.com/unset-sh/unset/blob/staging/apps/api/src/libs/atproto/bounded-fetch.ts).
The wrapper refuses a response larger than 1 MiB (1,048,576 bytes) before `@atproto` parses it, and
`libraryFetch` asks the guard for the same limit. A picture in a member's space (`com.atproto.space.getBlob`) may have
1,516,384 bytes in both: the largest picture unset makes, 1,500,000 bytes, and 16 KiB for transfer. DID documents and well-known handle documents use the
identity network, which stops at 64 KiB ([identities](../libs.md#identities-libsatprotoidentityts)).

The `@atproto` packages still depend on Zod 3 (`^3.23.8`), which the lockfile resolves to 3.25.76.
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) covers every Zod release below 4.6.6, so that
copy is inside the advisory; Better Auth's own copy, 4.6.7, is not. No Zod 3 release fixes it, and Zod 4 is not forced on
packages written for 3. The accepted advisory and when to look again are in `scripts/audit-advisories.baseline.json`.

## Confirmed email

Only members whose email is confirmed use unset.sh's member pages. Unset sends no mail and never stores the
address: the member's own PDS already confirms it, so the API asks it. Sign-in requests the `account:email`
permission as an optional scope (`src/libs/atproto/oauth/scopes.ts`); a grant without it still starts a session.
`com.atproto.server.getSession` includes `emailConfirmed` only for a grant that allows `account:email` read, so a
missing field means the grant cannot say, not that the email is unconfirmed
([PDS `getSession.ts`](https://github.com/bluesky-social/atproto/blob/main/packages/pds/src/api/com/atproto/server/getSession.ts)).

The answer is cached on Better Auth's `user.emailVerified`, with `user.emailCheckedAt` recording when the PDS gave
it; a null `emailCheckedAt` means no answer yet. Each sign-in asks afresh. `GET /me/session` serves the cache for
15 minutes and then asks again, within a 3-second limit, and answers `email` as `confirmed`, `unconfirmed` or
`unknown`. `POST /me/email/check` asks now; web's email page calls it when the member says they have confirmed.

The versions of the terms and the privacy notice a member agreed to are kept beside it, on `user.legalTerms` and
`user.legalPrivacy` with `user.legalAcceptedAt`, written by `PUT /me/legal` and answered as `legal` by
`GET /me/session`; web asks again when either version changes. They go with the user when the account is deleted.

| The PDS says                | Stored                                | `email`                       |
| --------------------------- | ------------------------------------- | ----------------------------- |
| confirmed or not confirmed  | the answer and the time               | `confirmed` or `unconfirmed`  |
| nothing: no `account:email` | emptied; asked again after 15 minutes | `unknown`                     |
| no answer in time           | unchanged; asked again after a minute | the last answer, or `unknown` |
| the grant is revoked        | unchanged; asked again after a minute | the last answer, or `unknown` |

A revoked grant ends no session. `POST /me/email/check` then answers `401 session_ended`, and the member reconnects.

Web lets `unknown` through: the gate is an anti-abuse and contact measure, not access control, which stays with
`may()`. A write of the cache that fails logs `email.save_failed`; a check at sign-in that throws logs
`email.check_failed`. Neither carries an identifier.

## Expired sign-in state

The API deletes expired OAuth state at startup and hourly in UTC, in a
[background job](https://github.com/unset-sh/unset/blob/staging/apps/api/docs/libs.md#background-jobs-libsvalkeyjobsts)
named `oauth-state` on the queue Valkey. One API copy does each run. It uses the existing database pool and role, does
not delay HTTP readiness, and its query is cancelled after five seconds or at shutdown.

State expires after ten minutes whether the job runs or not. For an abandoned sign-in, a healthy hourly
schedule therefore retains its expired row for roughly 70 minutes from creation at most, plus execution time.
If the API or the queue is down, storage retention grows; the job runs again as soon as both are back.

Look for `oauth.state_sweep_done` with `count` and `ms` to confirm a run. A failed run logs `jobs.failed` with
`job: oauth-state`, its `attempt` and the error's class as `kind`, never state contents, and is tried again after 1, 2,
4 and 8 seconds. After the fifth it logs `jobs.exhausted` (error), and `jobsExhausted` in the API's `/health` answer
counts it for 24 hours. Then investigate database availability, locks and backlog. Measure
query time and backlog before adding an index or batching.

## Expired sessions

At startup, and hourly as a background job, the API
([cleanup.ts](https://github.com/unset-sh/unset/blob/staging/apps/api/src/wiring/cleanup.ts)) ends what a member
who stopped visiting left behind. Better Auth deletes an expired session row
only when its token comes back, and the member's AT Protocol grant (which can write to their repository) lives as
long as any row rides on it. Each run ends the grant of up to 50 accounts whose sessions have all expired, through
the same last-session path a sign-out takes, then deletes the expired rows of accounts that still have a live session.
An account it has not reached yet keeps its rows, so a later run finds it. Each run takes its accounts by chance, so
some whose server never answers cannot keep the others waiting. A run may take a minute, since
each grant it ends is a revoke call to the member's server. Look for `session.sweep_done` and
`session.sweep_failed`, which carry `phase` and `ms`, with the `count` or a fixed `reason`.

## Replaced grants

A new sign-in takes the place of the member's stored grant and then ends the old one at their server; a last sign-out
ends it too. If the server is away or the API stops first, the old one waits in `app.replaced_grant`. The API asks again
at startup and hourly, for up to 50 of them, shared out among servers and accounts, those longest without a try first.
At most five of one account wait: `oauth.grants_given_up` counts the older ones forgotten here, which are not ended. A row is selected for at most seven days and
removed at the next hourly pass. A grant that does not open waits there too: `oauth.grant_set_aside` is an error for
each, with `key_missing` or `unreadable` as `reason`, and `oauth.grants_unopened` counts them every hour. More than one
or two at once means that the key ring is wrong. Look for `oauth.replaced_sweep_done` with the `count` that
went, and `oauth.replaced_sweep_failed`. A server that did not end one logs `oauth.revoke_failed`.

## Contracts and consumers

`apps/web` calls the internal operations and does not import this folder. The contract is the route schemas.
Elysia's official OpenAPI plugin serves an interactive reference at `/openapi` and the specification at
`/openapi/json` on the same internal listener, behind its existing transport access requirements. The JSON describes
that running API; no OpenAPI snapshot is committed. Web uses the routes' type, compiled into `dist/` and not committed.
Tests verify the live specification's route coverage, schemas and response content types. The server validates
`sh.unset.*` records with `@unset-sh/lexicons`.

How the stack runs is in this repository's [deploy/](https://github.com/unset-sh/unset/blob/staging/deploy/README.md). Each environment is a folder under `deploy/environments/<env>/`. This folder defines its migrations
and builds its image. [PDS](https://github.com/unset-sh/pds) owns the PDS packaging; this server owns the
integration with a member's PDS.

The [folder README](https://github.com/unset-sh/unset/blob/staging/apps/api/README.md) has the commands. This
section is `apps/api/docs/site/` in unset-sh/unset; edit it there.
