---
title: "How the API's libs talk to the outside"
description: "What src/libs holds, how shared clients are handed to features, and design notes for the egress guard, the sign-in lock, community founding, the chat homeserver client and the work-queue rule."
weight: 30
params:
  doc_kind: explanation
---

`src/libs/` holds our adapters to outside systems: Postgres, OpenFGA, Valkey, mail, the PDS, the chat homeserver and
the rest. Ports and adapters calls them adapters; Elysia's project layout calls the folder `libs`. Each folder keeps a
short header saying what it is for. This page holds the longer explanations behind four of them, how shared clients are
registered, and the rule every queue between services follows.

Only libs import outside libraries. Routes (`src/modules/`), product rules (`src/domains/`) and the HTTP shell
(`src/server/`) reach a library through a port a lib implements, so the library can be swapped in one place. The
HTTP framework is the one exception: Elysia and its plugins stay in the controllers, schemas and server files the
`sdk-home:elysia` rule names. Test tools such as fast-check stay in tests. `bun run boundaries` enforces both with the
`outside-libraries-in-libs` rule. A port lives with the code that calls it, in a module's `contracts.ts`: the
mail lib, for one, implements `SendMail` from `modules/confirmation/contracts.ts`.

## Shared clients, handed to features

`main.ts` is the composition root. It builds each shared client once from the configuration, through the factory in
`libs/<system>/create.ts` (`createDatabase`, `createValkeys`, `createAuthz`) or the lib's own file
(`createAuthDatabase`), and hands each feature the clients it uses as plain parameters: a feature's plugin is a
function of its clients that returns a named `new Elysia({ name })`. `libs/index.ts` names the record of shared
clients (`Clients`).

Nothing decorates a service client onto the request context. Elysia merges a plugin's decorators into every app that
uses it, so a decorated client would reach every sibling route, and a decorator can't be swapped for a fake in a test.
Elysia's own advice is to decorate only request-dependent properties
([best practice](https://elysiajs.com/essential/best-practice)); here that is the session, through the route guards.
A feature module never imports a lib, its config or the wiring (`modules-through-ports`).

`modules/health` shows the shape: `index.ts` takes `probes` (the shared clients' `ready` answers) as a parameter, and
`service.ts` decides readiness from them. `main.ts` passes the real clients.

Tests build the app the same way. `testApp(fakes, deps)` in `server/http/test-deps/app.ts` passes fakes from
`libs/testing` (`testClients`) and the test calls `app.handle(new Request(...))`, as Elysia's
[unit test guide](https://elysiajs.com/patterns/unit-test) shows. A client the test does not give is a stand-in that
throws when called, naming the member, so a test lists only what it reaches.

## Egress guard (`libs/egress`)

Every outbound request that a caller can influence names a policy. The guard resolves the host once, vets every
answer against the policy (public or private addresses, never a reserved range), and connects to the vetted address
itself. A check followed by a second resolution would lose to DNS rebinding, so the name is never resolved again.

`address-policy.ts` is the one place that decides which host names and addresses may be dialled. `ipaddr.js` reads
the addresses; the ranges, from the IANA special-purpose registries, are ours. The rules:

- One answer that is not allowed, or cannot be read, refuses the whole lookup.
- When DNS leaves one address family unanswered, the addresses of the other are used, checked the same way. The missing
  family has half the lookup's time to answer and is never dialled. When neither family gives an address, the request
  is refused.
- A public request reaches public addresses only. An internal one reaches private and loopback addresses only.
- IPv6 outside `2000::/3` is refused, apart from unique-local and loopback addresses for internal requests and the two
  forms below. 6to4, Teredo and IPv4-compatible addresses are refused whatever they hold.
- An IPv4-mapped address counts as the IPv4 address in it. One behind the NAT64 prefix `64:ff9b::/96` is public when
  the IPv4 address in it is, and otherwise refused, for internal requests too.
- A host with a zone ID, an empty or overlong label, more than one trailing dot or a stray bracket is malformed, and
  refused before any DNS question. One trailing dot is the DNS root and is dropped.

`isPublicHost` applies the same rules to a URL that something else will fetch, such as a picture SearXNG proxies. It
looks nothing up, so whatever fetches the URL has to check the answers itself.

`apps/api/scripts/egress-socket-check.sh` checks on Linux, from the server's socket, that `fetch` connects to exactly
the address the policy accepted. Run it with Docker after a Bun upgrade or a change to how the guard dials.

On Bun the connection is `fetch` to the vetted address, with the original name kept for `Host`, SNI and the
certificate check. An undici `Agent` with a pinned lookup is not used: Bun replaces undici with a shim whose connect
hooks do nothing, so a guard built on them would stop guarding without any error.

Redirects are followed only when a GET asks for them, and each hop is vetted again as a new request. Time, raw bytes
and decompressed bytes are all capped. Idempotent requests give each address but the last a short window to answer
before trying the next; a POST keeps its whole deadline on one address, since a timeout does not prove the request was
not applied.

## Answers from AT Protocol servers (`libs/atproto/bounded-fetch.ts`)

Anyone can run a PDS, so every answer is bounded before it is parsed: 1 MiB, 10 seconds, and 100 levels of objects and
lists, since code that walks a record calls itself for each level. The indexer checks the depth of its messages too,
before it parses them (`shared/json-depth.ts`), and the text checks read as deep and refuse to save what is deeper.
Only the erasure's listings that it reads for the record keys alone take any depth, so such a record is deleted like
any other. The deliveries and member lists that name the people a member wrote to keep the bound: when one of those
cannot be read, the erasure deletes none of them and reports that it did not finish.

A listing takes many answers, so `listing.ts` bounds their sum: 10,000 entries and about 16 MiB once parsed. A page too
large for one answer is asked for again with 10 entries, then with 1. A listing that passes a bound is unavailable,
never empty or cut short.

## Valkey (`libs/valkey`)

Every store in `libs/valkey` reaches Valkey through `clientOf` in `client.ts`, so all of them behave alike when Valkey
is slow, silent or gone. A command answers or fails within `VALKEY_TIMEOUT_MS`, connecting included. The plugin worker's
blocking read is the one exception: it gets the time it asks Valkey to wait as well.

```mermaid
flowchart TD
  A[A store sends a command] --> B{Connected?}
  B -- yes --> E[Send it once]
  B -- no --> C{Did connecting fail in the last 3 s?}
  C -- yes --> F[Fail at once]
  C -- no --> D[Connect; commands arriving meanwhile share this attempt]
  D -- connected --> E
  D -- refused or too late --> F2[Fail, and start the 3 s pause]
  E -- answered in time --> G[Return the answer]
  E -- no answer in time --> H[Fail and close the connection]
```

For example, Valkey stops for a minute while members add friends. The first request tries to connect and fails; for the
next three seconds the others fail at once; then one tries again. After Valkey returns, the next attempt connects, at
most three seconds later, and no one restarts the API. The same holds when Valkey was down as the API started.

- **Nothing runs late.** Bun's Redis client can queue commands while it reconnects, for minutes, so a write would land long
  after its request had failed. That queue is off, and no command is sent twice.
- **No outage is too long.** Bun's own reconnecting gives up for good after about 30 seconds, so it is off too.
- **One limit.** A command that reached Valkey just before it went silent may have run, although its caller saw a failure.

What a failure means is the caller's choice: a daily allowance refuses the action, while notification settings are read
from the member's PDS instead. Web has its own client for rate limits (`apps/web/src/lib/server/valkey/buckets.ts`), which
never waits for a connection and limits from process memory meanwhile.

[`outage.test.ts`](../src/libs/valkey/outage.test.ts) holds these rules against a real Valkey that it cuts off, silences and
restores. Client options: [Bun's Redis guide](https://bun.com/docs/runtime/redis).

## Background jobs (`libs/valkey/jobs.ts`)

Jobs run inside the API on [BullMQ](https://docs.bullmq.io/), in the queue Valkey. `jobs.ts` owns the connections,
retries and shutdown; what a job does stays with its feature. One deletes expired sign-in state
(`wiring/housekeeping.ts`), another finishes and repairs members' pages (`wiring/page-job.ts`, [below](#page-work)).

Postgres holds what must happen. The queue only says "look now", so losing it costs time, never work.

```mermaid
flowchart LR
  A[Commit the change] --> B[enqueue its id]
  B -- taken --> C[A worker in either API copy runs it]
  B -- refused --> D[The row waits]
  D --> E[The job's sweep: at start, soon after a refusal or a lost queue, and on its schedule]
  E --> B
  C -- fails --> F[Retry: 1, 2, 4 and 8 s later] --> C
  C -- fifth start fails --> G[jobs.exhausted, and jobsExhausted in /health]
```

To add a job, call `jobs.start({ name, run, sweeps, timeoutMs })` where the feature is wired, and call the `enqueue` it
returns after the commit.

- **`run(id, signal)`** rereads the rows and may run twice for the same change, so its effect is safe to repeat. It stops
  when `signal` aborts. A job carries its id only, never content, an email address or a code.
- **`enqueue(id)`** rejects when the queue did not take the request; it never reports work as asked for that was not.
  Asking again before the run starts changes nothing. Asking while it runs gives one more run afterwards.
- **`sweeps`** name the ids whose runs find what Postgres still holds, each on its own schedule. A feature with many rows
  lists the due ones there, by Postgres's clock, and enqueues each.
- **`concurrency`** is how many runs, each for another id, one API copy has under way: one unless given.
- **One run per id at a time,** across API copies. The exception is a worker that lost Valkey for over 30 seconds: another
  takes its job over while the first may still be busy, which is why a run is safe to repeat.
- **Attempts** count starts, so a job that kills its process stops too. A new request starts a new count: a feature that
  must give up for good keeps its count in its own row.
- **Failures** reach Valkey and the log as the error's class and phase, such as `run: PostgresError`. Its message, stack
  and cause stay out, because a database error can hold a member's data.
- **`jobsExhausted`** counts the jobs that gave up in the last 24 hours, at most 100 of each kind. A later success does not
  lower it. The health answer waits a second for it at most, then leaves it out.
- **Shutdown** aborts the runs and waits up to five seconds, before the process ends. The job is done by the other copy
  or after the restart.

BullMQ needs [ioredis](https://github.com/redis/ioredis), because Bun's client gives up after about 30 seconds without a
server. Nothing else uses it. A finished job is kept for 15 minutes, at most 120,000 of them, and the last 100 failed ones.
[`jobs.integration.test.ts`](../src/libs/valkey/jobs.integration.test.ts) holds these rules against a real Valkey and
Postgres.

## Sign-in lock (`libs/atproto/oauth/sign-in-lock.ts`)

The OAuth library's `callback` revokes the account's stored token set and deletes it before it stores the new one.
Every unset.sh session rides on its DID's token set and is deleted with it (migration 0006). Without a lock:

- a sign-in on a second browser would delete the first browser's session and every other session of the account;
- a last browser signing out at the same moment could count no sessions and then revoke the set the new sign-in had
  just stored.

So a sign-in (`during`) and a last-browser sign-out (`exclusive`) each hold the account's own OAuth lock, the one the
library takes around every token read, from first use until the scope ends. Inside a scope, the library's lock calls
for that account reuse what the scope holds, so one scope uses one lock and one lock-pool client however often the
library asks (a second client from the same bounded pool could wait on itself). A delete inside a sign-in waits for the
scope to end and is dropped when a store follows it, so the old set is replaced in place. An `exclusive` scope deletes at
once, and its lock stays held until its work ends rather than lapsing with the lock's usual idle timeout. An account's
deletion holds an `exclusive` scope too, until its user is gone (`libs/auth/accounts.ts`), and stops before its next step
when `lost` says the lock went.

Holding the lock is not enough on its own. It goes with its Postgres connection, and the work under it may run on; and
every other use of a token set, a restore or one call to the member's PDS (an `attempt`), has let go of it before it
deletes a set that failed. By then another replica may have finished a sign-in. So each scope remembers the versions it
read or wrote, by their ciphertext, and names them in everything it stores or deletes:

| Work                                      | May store over                                           | May delete                   |
| ----------------------------------------- | -------------------------------------------------------- | ---------------------------- |
| A sign-in that read a set                 | only that set; not at all once it knows its lock is lost | that set, and its own        |
| A sign-in that found none                 | nothing: it stores only where there is still none        | its own                      |
| A renewal                                 | only the set it read                                     | the same                     |
| A sign-out, or the deletion of an account | does not store                                           | the set stored when it began |

So a sign-in fails when the set it read is gone, because the member signed out or deleted their account meanwhile. They
can sign in again. A set that turns out dead and is deleted in that moment has the same effect.

A sign-out or a deletion never hands the OAuth library another set than the one it began with, or the library would revoke
it. If a newer set is stored at the end, it fails: a sign-out keeps its session, and a deletion is tried again. For example:

```mermaid
sequenceDiagram
  participant A as API process 1
  participant DB as Postgres
  participant B as API process 2
  A->>DB: Read token set 1, under the account's lock
  A->>A: The refresh is refused; the lock is let go
  B->>DB: The member signs in again: token set 2 replaces 1
  A->>DB: Delete token set 1, if it is still the one stored
  DB-->>A: Nothing deleted
  Note over A: The request answers "try again", and the new session stays
```

When nobody signed in meanwhile, the same delete removes the set and every session on it, and the member signs in again.
A failure of the database is never a reason to delete: the stores and the lock turn an error they do not know into
`store.unavailable` or `lock.unavailable`, because the library reads a bare `TypeError` as credentials it cannot use. A
stored key that does not load counts as such a failure too.

### How long a renewal may take

A refresh token works once. From the moment it is sent until the new set is stored, stopping loses the login: when the
library cannot store the new set, it revokes it and deletes the old one. So the store keeps offering the new set to a
failing Postgres, for example while it restarts. The limits fit together like this, counted from taking the lock:

| When                     | What                                             | Limit                                                    |
| ------------------------ | ------------------------------------------------ | -------------------------------------------------------- |
| before the token is sent | look up the member's server                      | the library's 10 s; nothing is lost                      |
| the token is sent        | wait for the server's answer                     | 10 s                                                     |
| the answer is there      | store the new set, in tries of 2 s               | until 9 s after taking the lock, but at least 4 s        |
| storing gave up          | revoke the new set, delete the old one           | 2 s for the revoke                                       |
| meanwhile                | another replica waits for the lock               | 10 s, then its caller hears "try again"                  |
| at SIGTERM               | send no more refresh tokens, wait for those sent | 20 s for the whole stop; the container is killed at 30 s |

With a server that answers within five seconds, the other replica always gets its turn. A slower one can make it give up,
which costs a retry and never a login. The longest renewal after the token is sent is about 18 seconds, inside the 20 a
stop allows. If Postgres is away for longer than the table allows, the member signs in again.

A sign-out that cannot take the lock, count the other sessions or end the grant fails and keeps its session, so the member
can try again. The hourly session sweep ends a grant that no session names once it is an hour old.

What a sign-in beside the deletion of its account does is under [Account erasure](domains.md#account-erasure).

unset's grants on communities (`libs/postgres/group-grants.ts`) follow the same rules in a smaller form. A renewal
replaces only the grant it read, within the limits above, and deletes no other. Today nothing renews one: they are saved
when a community is founded and revoked when the account is deleted. The save is tried for 4 s, because the community
already exists by then, and is refused while the founder's account is being deleted.

Tests: [`member-grants.integration.test.ts`](../src/wiring/member-grants.integration.test.ts) with two processes' wiring on
one database, and [`outage.integration.test.ts`](../src/libs/postgres/outage.integration.test.ts) for the errors.
Specification: [OAuth for AT Protocol](https://atproto.com/specs/oauth).

## Founding a community (`libs/atproto/group-host/provision.ts`)

The group host starts groups only for its founders and takes unset's word for who one is: an admission unset signs with
its `#atproto` key. For the signed-in member, unset:

1. asks the member's PDS for service auth to the host, for `redeemAdmission` and for `provisionGroup`;
2. redeems its admission for them (`org.atgrp.internal.redeemAdmission`; a founder already is answered the same);
3. calls `org.atgrp.internal.provisionGroup`, open to anyone who asks to join, as an OAuth client: the member's service
   auth names the founder, and the body carries unset's client assertion with a DPoP proof, as at the host's token
   endpoint. The answer holds a token response for the new group, kept as the member's grant on it;
4. ends the founder status the admission gave (`org.atgrp.internal.removeFounder`, by unset's own service auth, which
   the host takes from its operators), whatever step 3 did. A member founds only through unset and its checks, never by
   calling `createGroup` on the host directly. Their groups stay.

The DPoP proof and client assertion come from the OAuth library's own `OAuthServerAgent`, extended only to post to the
XRPC route and answer its nonce challenge. Its token set is checked as `exchangeCode` checks one: the group's DID must
name this host as its authorization server.

## Chat homeserver (`libs/chat-server`)

The API signs in to the homeserver with its own server ticket (kid `api`, audience `chat-server`, exactly `localpart`),
which the policy module (`apps/chat-server-policy` `ticket_login.py`) trades at `/_synapse/client/unset/server-login`
for an `m.login.token`. That sign-in passes no user-interactive auth, so this key cannot reset a member's cross-signing.

Deleting an account is the one request behind that auth. It passes only with the separate erase key (kid `erase`), which
the module accepts for `/account/deactivate` and, in its own ticket form, for listing and deleting the member's uploads
(`media_delete.py`, `/_synapse/client/unset/media/delete`).

Synapse is one fixed, configured origin on the internal network `chat`, reached through the egress guard. There is no
admin API and no admin token: ending a device is a sign-in on it followed by `/logout`, and ending all of them is that
for each device. Each token lives only for the call that uses it.

## Page work

Some of what a page needs happens in other places than Postgres: at the member's PDS, in their audiences' spaces, and in
OpenFGA. A request does it at once when it can. What is left goes to the job `page` (`wiring/page-job.ts`), which works
inside the API.

Three tables remember what is left; the queue holds DIDs and nothing else.

| Table                  | A row means                                             | Ends when                                                          |
| ---------------------- | ------------------------------------------------------- | ------------------------------------------------------------------ |
| `appview.page_change`  | Look at this page                                       | A try that began after the last ask found it right                 |
| `app.page_narrowing`   | A change to fewer people is unfinished, or was finished | [Its own states](domains.md#changes-to-fewer-people)               |
| `app.page_unpublished` | The audiences' copies may differ from the page          | [A publication finished](domains.md#copies-the-audiences-are-owed) |

```mermaid
flowchart TD
  I[The indexer sees a level change] --> P[(appview.page_change)]
  R[A request leaves something undone] --> P
  R -. prompt, after the commit .-> Q[BullMQ job page, id: the DID]
  L[Look: every 5 s and at start] -- unfinished narrowings, owed publications --> P
  P -- pages that are due --> L
  L --> Q
  Q --> T[A try: count it and set the next one, take the page's lock, do the work]
  T -- all done, and nobody asked since --> X[Delete the row]
  T -- anything left, or the process died --> P
```

- **A try is counted before it starts,** and the same statement sets the time of the next one: 30 seconds later, then
  twice as long each time up to 64 minutes, and six hours from the 30th try. A process that dies has therefore failed
  like any other, and no lease has to run out first.
- **A finished try deletes only the row it began with.** Each ask and each try gives the row a new `version`. An indexer
  or API from before that column changes only `due_at`, so that is compared too.
- **Nothing is let go.** From the eighth try `page.stuck` is logged as an error at each one, and `pagesStuck` in `/health`
  counts the pages that have come that far. The page is done as soon as what stood in its way is gone.
- **The page's lock is held throughout** (`domains/page/page-lease.ts`), with two connections of its own per API copy,
  so page jobs never take a request's. A process that lost the lock is refused by the
  [spaces' fence](../../../docs/decisions/0024-a-fence-orders-writes-to-a-members-spaces.md).
- **What one try does** (`server/jobs/page-job.ts` `syncPage`): it copies the level Postgres holds to OpenFGA when that
  narrows the page, finishes unfinished changes, brings both stores to the level the page record holds, moves the cards
  that level puts elsewhere, reading public pictures through the same Ozone check as the API, and publishes the audiences'
  copies when a card moved or a publication is owed.
- **The page record is read from the public repo** when the member's grant does not read it. A page nobody can read keeps
  its level for a day from the first try that failed (`unread_since`). Then it is closed to everyone but its owner
  (`page.closed_unread`) until it can be read.
- **Recording a level queues the page beforehand,** due a minute later, and takes that back once both stores have the
  level (`wiring/authz.ts`, `page-changes.ts` `ahead` and `finished`), unless anything else queued the page.
- **A look that fails** is logged as `page.look_failed` and is not counted in `jobsExhausted`: the next one is five
  seconds away.
- **Everyone is looked at once a day** (03:30 UTC) and at each start: every signed-in member's page is queued, so
  anything lost outside these rules is repaired within a day. So is each page whose level its own record has not
  confirmed, signed in or not: Postgres keeps it closed to others until it was read. The same run logs `authz.levels`.
- **An account reported active again** is asked about at its own PDS every ten seconds (`server/jobs/account-checks.ts`).

[`page-job.integration.test.ts`](../src/wiring/page-job.integration.test.ts) kills, pauses and doubles the process, empties
the queue and shifts the clock. It runs against a real PDS when `SPACES_PDS` names one.

## Graph work

Follows, friendships, requests and blocks live in the members' own spaces, and so does what must still be sent: a
delivery stays in its sender's private space until it has arrived. `app.graph_due` in Postgres says whose turn it is, when, and where the last
visit stopped in their inbox. The `graph` job (`wiring/graph-job.ts`) makes the visit; it works as [page work](#page-work) does,
and the queue again only says "look now".

```mermaid
flowchart TD
  N[A space host says the inbox changed] --> G[(app.graph_due)]
  A[A request is about to change relationships: due in a minute] --> G
  F[A request could not deliver: due now] --> G
  S[Look at everyone: at start and daily] --> G
  N & F -. prompt, after the commit .-> Q[BullMQ job graph, id: the DID]
  G -- look every 5 s: members who are due --> Q
  Q --> V[A visit: count it, then send, read the inbox, repair lists and public copies]
  V -- nothing left, and nobody asked since --> X[Delete the row]
  V -- more to do, unread, failed, or the process died --> G
```

- **A visit is counted before it starts** and leaves the member due again in 12 minutes in case it never ends. One that
  fails is made again after 30 seconds, then twice as long each time up to an hour. Until then nobody's asking brings
  the member back sooner. Nothing is given up.
- **A visit ends only what it began with.** Each ask and each visit gives the row a new `version`, and the visit under way
  keeps its version in front of the place (`version|place`). An ask meanwhile leaves the member due; a visit that was
  overtaken changes nothing.
- **A request asks first** (`domains/graph/publish.ts`): before it changes a relationship or the public copies, it asks
  for a visit in a minute, and takes that back once everything is done. A request that is cut off is therefore finished
  without the member.
- **Everyone is looked at** at each start and once a day (04:00 UTC), or every ten minutes when space hosts cannot tell
  of changes (`SPACE_NOTIFY_KEY` is not set). This finds what no callback told of.
- **The member's lock** is the requests' own, on two connections kept for the job.

[`graph-job.integration.test.ts`](../src/wiring/graph-job.integration.test.ts) kills and doubles the process, empties the
queue, takes the other member's host away and shifts the clock.

## Work queues and events between services

The plugin events' queue and its rules hold until N15
([what changes, and when](../../../docs/current-status.md#rules-that-are-changing)).

Work passes between services through two queues: `appview.page_change` (indexer and API to the API's page job, [page
work](#page-work)) and the `plugin-events` Valkey stream (API to plugin worker). There is no outbox or event bus. Each
follows the same rule, and a new queue follows it too:

- Delivery is at least once. A consumer can see the same work twice, after a crash, a deploy or a slow run.
- Each consumer is idempotent by its key: the DID for `page_change`, the dedupe key for plugin events
  (`plugin-event:<key>`, set by the publish script), and the record's `rev` for the indexer (`src/libs/postgres/appview-ingest.ts`).
- A consumer claims work and deletes it only once the work is done, and only if nobody asked for it again meanwhile. The
  plugin stream's pending entries play that part: an unfinished delivery is claimed again once idle.
- Every drop is logged with an event code and counts, never a member id: `plugin.event_dropped`,
  `plugin.event_unreadable` and `plugin.event_gone`. A raise that fails is logged as `plugin.event_raise_failed`; the
  member's own action has already succeeded.
- A capped queue warns before it trims: the plugin stream keeps about 10 000 entries and logs `plugin.events_near_cap`
  at 80%, at most once a minute per process.

## AppView indexer (`libs/tap`)

This process stays until N34 ([what changes](../../../docs/current-status.md#rules-that-are-changing)).

`src/indexer.ts` runs from the API image as its own service, with its own configuration (`indexerConfig`) and
Postgres role `indexer`. It reads Tap's channel (Bluesky's `indigo/cmd/tap`: it follows members' repos, checks
signatures and structure, backfills a repo when it is added and resends each event until it is acknowledged) and keeps
`appview.record` and `appview.account` in step with members' public `sh.unset.*` records
(`libs/postgres/appview-ingest.ts`). The API's routes read the index; the indexer answers no request.

- The index is a projection, never the truth: the PDS is. Any of it can be dropped and filled again from Tap, and no
  fact goes into `appview` that a member's repo does not hold.
- Role `indexer` sees schema `appview` and, in `app`, only the DID column of `app.erased_member`, so an erased member's
  records are not stored again.
- An event is acknowledged only once stored. One the index can never hold (over 1.5 MiB, failing its `sh.unset.*`
  lexicon, or a collection with none) is acknowledged and logged by reason, never by content. A record refused by its
  lexicon still deletes its earlier copy; a refused main page is stored as written, since a missing page reads as
  public and its `visibility` must apply.
- Writes are idempotent and an older revision never replaces a newer one: Tap delivers at least once, and several
  indexers may share the channel.
- An account its host reports inactive is hidden at once: page, bare page, pictures, avatar, search, plugins and agents
  answer as for an unknown account, except to its own member. An event that says it is active again does not show it;
  the page job first asks its PDS (`com.atproto.sync.getRepoStatus`, `libs/postgres/account-checks.ts`), and the
  answer counts only while the stored status is the one it asked about. A sign-in asks again too. An account Tap never
  reported keeps the read from its PDS, once the PDS says it is active.
- A read the index cannot answer is `unavailable`, never a read from the PDS instead.
- A main page (`sh.unset.actor.page`, `self`) whose `visibility` changed is queued in `appview.page_change`, in the
  same transaction as its write, for the page job. Only `sh.unset.*` collections are indexed; space records never
  come through Tap.

## Chat media bucket (`libs/media-bucket`)

The API stores no files. It deletes chat's attachments from Synapse's bucket with a delete-only key
(`libs/media-bucket`, `domains/chat/media.ts`). A feature that stores files adds its own object-store port and S3
adapter, with tests against RustFS (`deploy/services/rustfs`) or the provider chosen by then.

## Startup and hourly housekeeping (`server/jobs/cleanup.ts`)

This stays until N29 ([what changes](../../../docs/current-status.md#rules-that-are-changing)).

The notification sweep, the expired-session sweep, evidence retention, the erasure retry, the abandoned sign-up sweep and
the sweep of agents' expired tokens run at API startup and hourly on a timer in each API process. Reads enforce each expiry
without them. Expired OAuth state is a [background job](#background-jobs-libsvalkeyjobsts), and so is any new background
work.
