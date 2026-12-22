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

The running API serves health, sign-in, the caller's session and the caller's profile. Web is the only caller.
Paths, status codes and the way each route wraps Better Auth are in
[How the server's routes answer](https://github.com/unset-sh/unset/blob/staging/apps/api/docs/api-conventions.md).

Further operations still move across from [Undefined6799/unset](https://github.com/Undefined6799/unset), which stays
read-only.

## How it is shaped

This is today's shape. The folders, OpenFGA and hourly cleanup change step by step, and each stays until its row lands
([what changes, and when](https://github.com/unset-sh/unset/blob/staging/docs/current-status.md#rules-that-are-changing)).

`src/main.ts` builds each dependency once, through the area wiring in `src/wiring/`, and passes it in. Domain code depends on ports it defines. Postgres,
OpenFGA, Better Auth and AT Protocol stay in `src/libs/`.

HTTP is Elysia, one feature to a folder under `src/modules/`: the controller, its schemas, and the port it calls.
`src/server/http/internal-api.ts` mounts those groups. A refusal is a problem document on every route, including a body
that fails its schema and a path that matches nothing.

Product queries use Bun's SQL client, with the connection given in code. Better Auth's tables use a separate
Postgres role and their own Bun SQL pool through Drizzle. Every authorization check goes through `may()` in `@unset-sh/authz`,
and a check that does not answer is refused.

## AT Protocol adapter

AT Protocol OAuth, and reads and writes on the member's personal data server, go through
`src/libs/atproto/`. Outbound response bodies on that fetch are size-capped. The composition root passes
the egress guard's `libraryFetch` into `createOAuthClient`, which wraps it with
[`boundAtprotoFetch`](https://github.com/unset-sh/unset/blob/aa4199e203e10a05b25023df91df2c89128c415a/apps/api/src/libs/atproto/bounded-fetch.ts).
The wrapper refuses a response larger than 1 MiB (1,048,576 bytes) before `@atproto` parses it, and
`libraryFetch` asks the guard for the same limit. DID documents and well-known handle documents use the
identity network, which stops at 64 KiB. This cap is on staging at `aa4199e203e10a05b25023df91df2c89128c415a`,
which contains the change from pull request 186.

`@atproto` still depends on Zod 3. `apps/api/package.json` pins `@atproto/api` 0.30.3 and
`@atproto/oauth-client` 0.9.3. Those packages and `@atproto/lexicon` declare `zod` at `^3.23.8`. The lockfile
resolves that range to `zod` 3.25.76 under each `@atproto` package. Better Auth resolves a separate `zod`
4.6.7. [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) covers every Zod release below
4.6.6, so the Better Auth copy sits outside the advisory and the `@atproto` copy sits inside it. On 28
November 2026 the npm registry's current releases were `@atproto/api` 0.32.9, `@atproto/oauth-client` 0.9.8
and `@atproto/lexicon` 0.7.22. Each of those releases, and the `next` and `alpha` tags published for the same
packages, depends on `zod` `^3.23.8`. None depends on Zod 4.6.6 or later. The advisory stays open until
upstream ships a release line that does not pull vulnerable Zod 3. These package versions are unchanged.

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
| the grant is revoked        | every session on it ends              | `401 no_session`              |

Web lets `unknown` through: the gate is an anti-abuse and contact measure, not access control, which stays with
`may()`. A write of the cache that fails logs `email.save_failed`; a check at sign-in that throws logs
`email.check_failed`. Neither carries an identifier.

## Expired sign-in state

The API deletes expired OAuth state at startup and hourly in UTC through
[Bun's native in-process cron](https://bun.com/docs/runtime/cron). The
[cleanup lifecycle](https://github.com/unset-sh/unset/blob/staging/apps/api/src/server/jobs/cleanup.ts)
uses the existing database pool and role. It runs without delaying HTTP readiness, contains failures, and cancels
active work on shutdown. Each query has a five-second cancellation deadline; shutdown waits up to five seconds
for cleanup to settle. That drain limit does not guarantee the entire process has exited.

State expires after ten minutes whether cleanup succeeds or not. For an abandoned sign-in, a healthy hourly
schedule therefore retains its expired row for roughly 70 minutes from creation at most, plus execution time.
If the API is down or cleanup fails, storage retention grows; the next startup or scheduled attempt catches up.
This API availability trade-off was accepted for housekeeping, without adding a separate worker deployment.

Look for `oauth.state_sweep_done` with `count`, `ms` and `phase` to confirm a run. A failed run emits
`oauth.state_sweep_failed` with a fixed `reason`, never state contents. Repeated `database` or `timeout` failures
require investigating database availability, locks and backlog. A `schedule` failure requires correcting startup
scheduling and restarting; `drain_timeout` means cancellation did not settle within the shutdown wait. Measure
query time and backlog before adding an index or batching; retries stay on the normal schedule.

## Expired sessions

The same schedule ends what a member who stopped visiting left behind. Better Auth deletes an expired session row
only when its token comes back, and the member's AT Protocol grant (which can write to their repository) lives as
long as any row rides on it. Each run ends the grant of up to 50 accounts whose sessions have all expired, through
the same last-session path a sign-out takes, then deletes the expired rows of accounts that still have a live session.
An account it has not reached yet keeps its rows, so the next run finds it. A run may take a minute, since
each grant it ends is a revoke call to the member's server. Look for `session.sweep_done` and
`session.sweep_failed`, which carry the same aggregate fields as the state sweep.

## Contracts and consumers

`apps/web` calls the internal operations and does not import this folder. The contract is the route schemas.
Elysia's official OpenAPI plugin serves an interactive reference at `/openapi` and the specification at
`/openapi/json` on the same internal listener, behind its existing transport access requirements. The JSON describes
that running API; no OpenAPI snapshot is committed. Web uses the generated `internal/app.d.ts`, not committed.
Tests verify the live specification's route coverage, schemas and response content types. The server validates
`sh.unset.*` records with `@unset-sh/lexicons`.

How the stack runs is in this repository's [deploy/](https://github.com/unset-sh/unset/blob/staging/deploy/README.md). Each environment is a folder under `deploy/environments/<env>/`. This folder defines its migrations
and builds its image. [PDS](https://github.com/unset-sh/pds) owns the PDS packaging; this server owns the
integration with a member's PDS.

The [folder README](https://github.com/unset-sh/unset/blob/staging/apps/api/README.md) has the commands. This
section is `apps/api/docs/site/` in unset-sh/unset; edit it there.
