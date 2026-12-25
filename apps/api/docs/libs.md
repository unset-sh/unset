---
title: "How the API's libs talk to the outside"
description: "What src/libs holds, how shared clients are handed to features, and design notes for the egress guard, the sign-in lock, community founding, the chat homeserver client and the work-queue rule."
weight: 30
params:
  doc_kind: explanation
---

`src/libs/` holds our adapters to outside systems: Postgres, Valkey, mail, the PDS, the chat homeserver and
the rest. Ports and adapters calls them adapters; Elysia's project layout calls the folder `libs`. Each folder keeps a
short header saying what it is for. This page holds the longer explanations behind some of them, how shared clients are
registered, and the rule every queue between services follows.

Only libs import outside libraries. Routes (`src/modules/`), their rules and the HTTP shell (`src/app.ts`,
`src/shared/http/`) reach a library through a port a lib implements, so the library can be swapped in one place. The
HTTP framework is the one exception: Elysia and its plugins stay in the controllers, schemas and server files the
`sdk-home:elysia` rule names. Test tools such as fast-check stay in tests. `bun run boundaries` enforces both with the
`outside-libraries-in-libs` rule. A port lives with the code that calls it, in a module's `contracts.ts`: the
mail lib, for one, implements `SendMail` from `modules/security/confirmation/contracts.ts`.

## Shared clients, handed to features

`main.ts` is the composition root. It builds each shared client once from the configuration, through the factory in
`libs/<system>/create.ts` (`createDatabase`, `createValkeys`) or the lib's own file
(`createAuthDatabase`), and hands each feature the clients it uses as plain parameters: a feature's plugin is a
function of its clients that returns a named `new Elysia({ name })`.

Nothing decorates a service client onto the request context. Elysia merges a plugin's decorators into every app that
uses it, so a decorated client would reach every sibling route, and a decorator can't be swapped for a fake in a test.
Elysia's own advice is to decorate only request-dependent properties
([best practice](https://elysiajs.com/essential/best-practice)); here that is the session, through the route guards.
A feature module never imports a lib, its config or the wiring (`modules-through-ports`).

`shared/http/health` shows the shape: `index.ts` takes `ready` as a parameter. `main.ts` makes it once from the shared
clients (`service.ts`, `createReadiness`) and gives the same one to the probe's own listener.

Tests build the app the same way. `testDeps(overrides)` in `app-tests/test-deps/index.ts` gives `createServer` its
dependencies and the test calls `app.handle(new Request(...))`, as Elysia's
[unit test guide](https://elysiajs.com/patterns/unit-test) shows. An operation the test does not give throws when
called, naming itself, so a test lists only what it reaches.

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

Redirects are followed only when a GET asks for them, and each hop is vetted again as a new request. A step from
`https` to `http` is refused. So is another origin when the request carries `Authorization`, `Cookie`,
`Proxy-Authorization` or `DPoP`; any other request goes there with `Accept` and `Accept-Language` only.

One deadline covers the whole call: the upload, DNS, every hop and the answer's body. A body is capped twice, as it
arrives and as it decodes, and one sent in several encodings at once is refused. Whatever ends a call early closes its
connection. Bun itself refuses an endless header or chunk extension. It passes over any number of interim answers (`103`)
without telling the guard, so only the deadline bounds those.

A GET, PUT or DELETE gives the first address five seconds to answer, and goes to the second only after that time or a
connection that failed or was lost. It may do so once in the whole call, whichever hop of a redirect needs it. An answer
that is no HTTP, a certificate that does not fit and a body cut short are final. A POST is sent once, with its whole
deadline, since a timeout does not prove that it was not applied.

Every network failure leaves as a `NetGuardError` with its own code, and `isUnreachable` tells an outage from a refusal,
also inside the error a library wraps it in. This keeps members signed in: the AT Protocol OAuth library deletes a token
set when a `TypeError` reaches it, which is what Bun throws for a lost connection. The guard also reads the whole body
before it hands over the answer, because the library does not wrap an error from reading one.
`wiring/renewal-outage.integration.test.ts` holds both with the real library.

## Public records and files (`libs/atproto/pds/repo-client.ts`)

Everything in a public repo is read and written with the official client, `@atproto/lex-client`, typed by the
`com.atproto` lexicons that `packages/lexicons` generates. `publicClient` asks with no session; `memberClient` runs on
the session `pdsCall` gives an operation, so the token, the DPoP proof and the deadline are the same whichever client
sends. No other file builds a client (`pds-call.guard.test.ts`). `@atproto/api` stays for service
tokens, reports and the list of what a repo holds.

The client reads an answer of any size, so it only ever gets a fetch that has already counted the bytes and the depth.
Its own listing has no bound on pages, so listings stay in `listing.ts`. A file may be larger than 1 MiB; an error in
place of one may not (`boundFileFetch`, and `boundMemberFetch` for a member's own session). The client never asks twice: `pdsCall` decides that.

## Spaces (`libs/atproto/pds/space-client.ts` and `space-reader.ts`)

Spaces go through the same client with the methods of `@atproto/lex-space`. An account's own repo in a space, a group's
included, is read and written over its session (`space-client.ts`). Someone else's is read with a credential from the
space's host, which the package's `SpaceReader` asks for, signs with and renews (`space-reader.ts`).

What the package leaves open, the API adds:

- **One reader for each request.** The host checks its member list when it gives a credential, not on each read. A
  reader keeps its credentials to itself, one for each viewer and space. `onePerCall` makes a new one for each call, and
  its `visit` gives one to a run that reads many records. The package's own cache holds a credential for as long as it is
  valid, up to an hour, so the reader does not use it.
- **One deadline for a credential.** The tokens from the viewer's PDS and the requests to the space's host share 15
  seconds. A read that waits for a credential waits no longer than its own 15 seconds. All of them end with the request's
  read or change they are part of (`shared/change-time.ts`): a page's cards are read eight at a time, and each batch
  would otherwise get 15 seconds more.
- **Whole listings.** The package's iterators end without an error at a repeated cursor and have no limit, so each page
  goes through `listing.ts`.
- **Answers that say enough.** A successful answer without a valid CID or revision is an error, never "not there": a save
  is checked against them. All pages of a member's spaces are read before one is made, and an erasure empties every space
  of a type. An export that finds two of one type is unavailable, since one would pass for all.
- **Records as they were sent.** The client refuses a whole answer for one record outside the data model. It parses only
  what surrounds the records of a listing (`as-sent.ts`), so a record with odd content costs itself.
- **Addresses.** A host is where the identity resolver says the account is, through the egress guard, whatever else the
  account's document names.
- **Conflicts.** The space methods take no swap, so the
  [fence](../../../docs/decisions/0024-a-fence-orders-writes-to-a-members-spaces.md) and the check of the revision
  before a write stay.

A read whose credential is refused, or whose record fails its MAC, is sent once more by the package with a new
credential or key, inside the same 15 seconds. Nothing else is asked twice outside `pdsCall`. Letting someone into a space
is not asked twice there either: they may have been taken off the list in between.

A public read (`public-record.ts`) has four outcomes, and one never stands for another:

| Outcome       | When                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------- |
| The record    | The PDS sent one, of whatever type; the owning domain validates it                          |
| `not_found`   | The PDS said so by name (`RecordNotFound`, `BlobNotFound`) with a 400 or 404                |
| `failed`      | The answer broke the contract, was refused by a bound or a redirect, or was another refusal |
| `unavailable` | Nobody answered in time, or the PDS answered 5xx or 429                                     |

A record is swapped on the CID it was read at, or on "there is none". One that comes without its CID is not written
over.

**A write whose answer does not settle it stays unconfirmed.** It counts as failed, with nothing written, only after a
refusal that the PDS source documents, under the status it comes with (`WROTE_NOTHING` in `pds-errors.ts`). A lost
answer, a 5xx, a 408, a 429, a 409 that is no `InvalidSwap` and any other name leave it open, and so does a result that
is not the one of its own write. A deleted card stays hidden from readers until the repo has been seen without it.

A call that failed for now says when it certainly wrote nothing (`wroteNothing` in `pds-call.ts`):

| `wroteNothing` | When                                                            | A commit of cards comes back as |
| -------------- | --------------------------------------------------------------- | ------------------------------- |
| `not_sent`     | The session could not be restored, or the time was already up   | `pds_unreachable`               |
| `refused`      | A documented 401, while the member's credentials are still here | `failed`                        |
| Left out       | Anything else, or an earlier attempt may have landed            | `unconfirmed`                   |

**An uncertain write is never sent again.** Only a request that the PDS refused before it ran it goes out twice: the
OAuth library answers a DPoP nonce challenge ([RFC 9449, section 9](https://www.rfc-editor.org/rfc/rfc9449#section-9))
and an expired token once each.

**An account is inactive only when its PDS says so**: `active: false`, or `RepoNotFound`. After any other answer the
account stays as hidden as it was and is asked about again. A PDS without `getRepoStatus` (501) has said nothing about
the account, so it is asked again too. That PDS is the one in the DID document as it is at that moment.

## Answers from AT Protocol servers (`libs/atproto/bounded-fetch.ts`)

Anyone can run a PDS, so every answer is bounded before it is parsed: 1 MiB, 10 seconds (the guard's), and 100 levels of
objects and lists, since code that walks a record calls itself for each level. The indexer checks the depth of its
messages too, before it parses them (`utils/json-depth.ts`), and the text checks read as deep and refuse to save what
is deeper. Only the erasure's listings that it reads for the record keys alone take any depth, so such a record is deleted like
any other. The deliveries and member lists that name the people a member wrote to keep the bound: when one of those
cannot be read, the erasure deletes none of them and reports that it did not finish.

A picture is the one answer that may be larger: `LARGEST_PICTURE_BYTES` (`packages/server-kit`), 1,500,000 bytes, is the
most the image worker writes, the lexicons take and any reader accepts, and `PICTURE_READ_BYTES` adds 16 KiB for what a
server's compression may add on the way. In a member's own session that holds for `com.atproto.space.getBlob` alone,
both in the guard (`libraryFetch`) and before the client (`boundMemberFetch`); the file itself is held to the exact
number by `isRecordFile`. An API process reads at most 48 pictures from members' spaces at once, 16 from one server and
6 of one member's (`modules/image/private-reads.ts`): 73 MB of files on their way, and under 300 MB if every one were
being copied at the same moment. That is for reading alone: a picture someone else is shown is then screened and sent,
and is in memory for as long as that takes, without a place. A read waits up to 12 seconds to begin, the look for its
member's server included, and has 25 seconds in all; then it is unavailable.

One server that does not answer holds 16 places and leaves 32. Three of them together can still hold all 48, and then
the private pictures of everyone else wait too, up to those 12 seconds, and may be unavailable until the slow reads end:
a try has 10 seconds. A server is the host the member's grant is for, as that is where the read goes, also while their
DID document names another. It is asked for again as the read begins, and a read whose member moved meanwhile gives its
places back and waits once more, for the new one, within the same 12 seconds. So whoever runs three hosts, with three
members on each, can do that on purpose. It delays private pictures alone; a page, its words and public pictures do not
use these places. A healthy server is not held up by its 16: measured on one computer with pictures of 300 kB, 100
members who open six pictures each at the same moment had all 600, half of them within 6 seconds and nearly all within
11, from a server that takes 100 ms for each of a read's three calls. With 12 places 120 of the 600 were unavailable;
with 24, two dead servers would hold everything.

A listing takes many answers, so `listing.ts` bounds their sum: 10,000 entries and about 16 MiB once parsed. A page too
large for one answer is asked for again with 10 entries, then with 1. A listing that passes a bound is unavailable,
never empty or cut short. So is one with a malformed cursor, or with an entry that does not say which record, member or
space it is about. What a record holds is not checked here.

## Identities (`libs/atproto/identity.ts`)

Each process has one resolver for handles, DIDs and PDS addresses, built in `wiring/atproto-runtime.ts`. The official
packages resolve, check and cache; `identity.ts` adds what they leave open.

**A handle counts when both directions agree**: it resolves to the DID, and the DID's document names it first
([handles](https://atproto.com/specs/handle), [DIDs](https://atproto.com/specs/did)). `resolve` answers only then, and
`handleOf` says whether an account may be shown under its handle. No other file can ask for one direction alone.

**"Not there" and "could not be asked" stay apart.** An `IdentityError` is `not_found`, `invalid_doc` or `unverified`
when somebody answered, and `unavailable` when nobody did. A refusal is remembered for `IDENTITY_ABSENT_TTL_S`, an
outage never.

**A name from before an outage is not a verified one.** While a handle cannot be checked, `handleOf` answers
`last_known` with the one that last verified, for at most an hour. An answer passes it on as `lastHandle`, never as
`handle`, so a page can show it and nothing can link, match, credit or permit by it. A notification or a friend request
says who did something, so there the DID stands in, not `lastHandle`. An answer that the handle or account is gone ends
it at once.

| What changed               | When it counts                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| The account's handle       | The new one works at once for whoever types it; the old one ends within `IDENTITY_CACHE_TTL_S` |
| Who has the handle         | Within `IDENTITY_CACHE_TTL_S`; the former owner is not shown under it again                    |
| The PDS                    | Reads follow within `IDENTITY_CACHE_TTL_S`; writes as below                                    |
| The account is tombstoned  | Within `IDENTITY_CACHE_TTL_S`                                                                  |
| The account is deactivated | Not in its DID document: the AppView index and the PDS's `getRepoStatus` say so                |

When the directory cannot be asked, an answer is used until it is `IDENTITY_CACHE_TTL_S` old, five minutes unless set,
and no longer: then a page, a card and a picture are refused as unavailable. Only a handle may be shown after that, as the
account's last known one.

**Sign-in.** The OAuth specification
[recommends identity caches under ten minutes](https://atproto.com/specs/oauth#identity-authentication), so the start
of a sign-in may use an answer up to five minutes old. Before a token's `sub` is trusted, and before each renewal, the
library passes `noCache` and the DID's document is fetched again.

**Writes after a move.** The OAuth library sends a member's writes to the PDS their token was issued for until it renews
the token. How long a token lasts is each provider's choice: 60 minutes on the PDS we pin, longer perhaps on others. So
`oauth-client.ts` (`followingMoves`) compares that PDS with the DID document this process holds, without asking for it,
and when they differ the token counts as expired. The renewal goes on at the new PDS, or ends the session when that
names another authorization server. What is left: a write goes to the old PDS for up to `IDENTITY_CACHE_TTL_S` after the
move, or, in a process that holds no document of the account, until the token is renewed. An account deactivated there
refuses it and the member sees an error; one still active takes it, and the member sees it saved.

**A PDS address in a document is somebody else's text.** It must be a bare `https` origin on port 443, with a public
name or one from `INTERNAL_HOSTS`, in the first matching service; anything else is no address. The egress guard then
vets what the name resolves to.

**Load.** Callers asking for one identity at once share one lookup, an outage included, and one question asks for a
document once, failed or not. Each cache has one half for
members and one for everyone else, of `IDENTITY_CACHE_MAX` entries and 32 MiB each, so looking up many strangers never
costs a member their place.

## Valkey (`libs/valkey`)

The API uses two Valkeys: a cache, which may forget, and a queue, which keeps what it is told. `create.ts` opens one
connection to each and every store in `libs/valkey` shares it. Only the background jobs, whose BullMQ brings ioredis,
have their own. All go through `clientOf` in `client.ts` except BullMQ, so all behave alike
when Valkey is slow, silent or gone. A command answers or fails within `VALKEY_TIMEOUT_MS`, connecting included.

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
- **A command that gets no answer in time takes the connection with it.** The others waiting on it fail too, and the next
  one connects anew.

What a failure means is the caller's choice. A limit never counts an action for free:

| When its Valkey does not answer       | The caller                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| New members' daily counts             | Refuses with 503 `trust_unavailable`; `GET /me/trust` answers null, and web says unknown |
| Agent calls                           | Refuses with 503                                                                         |
| Picture drafts, and their daily count | The upload answers 503 `unavailable`                                                     |
| Plugin notices and plugin bookmarks   | The plugin's call fails; nothing is sent or saved                                        |
| Plugin runs' places                   | The run is refused                                                                       |
| Reports once                          | The report is sent, possibly twice                                                       |
| Picture check verdicts                | Checks the picture again                                                                 |
| Known-abuse screen verdicts           | Asks the list again, of the hashes in Postgres                                           |

Web has its own client for rate limits (`apps/web/src/lib/server/valkey/buckets.ts`), which never waits for a connection
and limits from process memory meanwhile.

### Limits

`counter.ts` counts at most so many in a window with one command, [`INCREX`](https://valkey.io/commands/increx/), which
needs Valkey 9.2. It adds one, refuses past the limit without counting, and gives the count its expiry, all at once.
An older queue Valkey would answer everything else and refuse every count, so the API is not ready with one: `/health`
asks for the command once per connection, and answers 503 without it. The cache's version does not matter here.

A queue Valkey that does not answer is another matter: the API stays ready, because pages need no queue. What does need
it refuses by itself (the table above), and the health answer inside the container shows `queueAway: 1`.

For example, a plugin may send a member 10 notices an hour. The first at 10:05 starts the hour, the eleventh is
refused, and at 11:05 the count is gone.

| Limit                     | Window                          | Key                                                 |
| ------------------------- | ------------------------------- | --------------------------------------------------- |
| New members' allowances   | The UTC day                     | `trust-day:<action>:<did>:<date>`                   |
| Pictures sent for drafts  | The UTC day                     | `image-drafts-day:<did>:<date>`                     |
| Agent calls               | An hour from the member's first | `agent-budget:<member>`                             |
| Plugin notices, bookmarks | An hour from the plugin's first | `plugin-notices:…`, `plugin-bookmarks:<did>:<hash>` |

- **A count always ends.** `INCREX` changes no expiry when it refuses, so a full count that lost its expiry would refuse
  for ever. A refusal therefore reads the time left and gives such a count one more window.
- **What is given back returns to its own day.** A spend made at 23:59 and given back after midnight leaves the new day's
  count alone.
- **A running place is not a count.** `plugin-run-slots.ts` keeps a lease per run in a script: each place ends by itself,
  and only the run that took it gives it back.

[`outage.test.ts`](../src/libs/valkey/outage.test.ts) holds these rules against a real Valkey that it cuts off, silences and
restores. Client options: [Bun's Redis guide](https://bun.com/docs/runtime/redis).

## Background jobs (`libs/valkey/jobs.ts`)

Jobs run inside the API on [BullMQ](https://docs.bullmq.io/), in the queue Valkey. `jobs.ts` owns the connections,
retries and shutdown; what a job does stays with its feature. [Housekeeping](#housekeeping-wiringcleanupts) is jobs too. Two delete old rows at start and hourly
(`wiring/housekeeping.ts`): expired sign-in state, and rows of `app.work_lease` unused for an hour, at most 20,000 in a
run. Another finishes and repairs members' pages (`modules/page/jobs.ts`, [below](#page-work)), one runs plugins for
their member's events ([below](#plugin-events)), and one screens pictures from other servers
([domains.md](domains.md#pictures-and-uploads)).

Postgres holds what must happen. The queue only says "look now", so losing it costs time, never work. Plugin events are
the exception: no row holds them. A picture's screening has none either: whoever views the picture next asks again.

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
  lists the due ones there, by Postgres's clock, and enqueues each. `apartMs` drops a run asked for sooner than that after the
  last, a copy's start included; use it where each run has others' servers asked. Choose the rows in a `WITH`: Postgres may run a
  subquery with `LIMIT … FOR UPDATE SKIP LOCKED` again for each row, and so take more than the limit.
- **`concurrency`** is how many runs, each for another id, one API copy has under way: one unless given.
- **`once`** makes the id one delivery: while its job waits, runs or is kept as finished, asking again changes nothing.
  No time is guaranteed. A job that was done is kept for 15 minutes or until 120,000 others are done, one that gave up for
  a day or until 100 others gave up, and a queue that lost its data has forgotten both. After that the same id runs again,
  so an effect that must not repeat is held off in Postgres.
- **One run per id at a time,** across API copies. The exception is a worker that lost Valkey for over 30 seconds: another
  takes its job over while the first may still be busy, which is why a run is safe to repeat.
- **Attempts** count starts, so a job that kills its process stops too. A new request starts a new count: a feature that
  must give up for good keeps its count in its own row.
- **Failures** reach Valkey and the log as the error's class and phase, such as `run: PostgresError`. Its message, stack
  and cause stay out, because a database error can hold a member's data.
- **`jobsExhausted`** counts the jobs that gave up in the last 24 hours, at most 100 of each kind. A later success does not
  lower it. The health answer waits a second for it at most, then leaves it out.
- **Shutdown** comes in two parts. `stopWork` aborts the runs and waits up to five seconds; the job is done by the other
  copy or after the restart. `stop` leaves the queue once the last request has ended, so one that finishes meanwhile can
  still ask for a job. A plugin event under way to the queue is waited for, as no row holds it.

BullMQ needs [ioredis](https://github.com/redis/ioredis), because Bun's client gives up after about 30 seconds without a
server. Nothing else uses it. A finished job is kept for 15 minutes, at most 120,000 of them, and a failed one for a
day, at most 100 of each kind. Every minute the API removes what is older, the queue's own events too: a job names a
member, and BullMQ removes an old one only when another ends.
[`jobs.integration.test.ts`](../src/libs/valkey/jobs.integration.test.ts) holds these rules against a real Valkey and
Postgres.

## Sign-in lock (`libs/atproto/oauth/sign-in-lock.ts`)

All browsers of a member use one token set, the one stored for their DID. A browser's session does not end with it: a
sign-out, an erasure and the session sweep delete sessions themselves. The OAuth library's own `callback` ends the account's stored token set and deletes it before anyone could refuse the new
one, so a sign-in does not run it over our store. Nor does an ending: it calls the library's `revoke` on a client whose
only store is its own memory, holding the one set to end (`oauth-client.ts` `endSaved`). A sign-in goes in this order (`oauth/grant.ts` `finish`), and everything that can refuse comes before
the stored set is touched:

1. Read the sign-in's state without spending it. None: `expired`.
2. Compare the browser's nonce. Another browser, or one without a nonce: `state_mismatch`, and the state is deleted, so
   that sign-in is over everywhere. The server sent the answer to one browser; whoever is handed its address must not
   finish it in the browser that started it. Only who knows the state, 128 random bits, can end a sign-in so.
3. Take the state in one statement, so of two equal answers one goes on, and exchange the code. The new set is in memory.
4. The account is the one the handle named, else `account_mismatch`.
5. Ask the member's PDS, with the new set, to list their private space, which membership needs. Left out by the member:
   `scope_missing`. A server that says it does not know the call: `spaces_unsupported`. Any other answer is no answer:
   `pds_unreachable`. The official PDS before 0.6.0 has no spaces and never says so in its metadata; `private-space-check.ts`
   lists the answers it gives instead.
6. Take the account's turn and read the stored set. If the read fails, the sign-in fails. A set that is read but does not
   open, with its key missing or wrong or the row damaged, does not keep the member out: step 8 sets it aside as it is.
7. Refuse while the browser is signed in to another account (`other_account`): one browser, one account, and whoever is
   in it signs out first. A session that ended counts for nothing, and one that cannot be read fails the sign-in. Refuse
   too when this browser has started another sign-in since (`replaced`, below). Then make the browser's session
   (`admit`), or for a reconnect look once more that the session which asked is still there, and refuse it then if the
   browser started another sign-in in the meantime. "Sign in again", started from a session, needs that session alive
   too, and a sign-in started before the member asked for a deletion makes no account after it: both are `expired`.
8. Store the new set over the old one in one statement, which also puts the old one in `app.replaced_grant`. The same
   transaction asks again whether this sign-in is still the browser's open one and its session is still there
   (`app.admits_grant`), so one that was overtaken since step 7 stores nothing. It locks the browser, then the member,
   then the session, the order a deletion takes them in.
9. Let go of the turn, end the old set at its server and delete its row there. Others that still wait are the hourly
   cleanup's: a sign-in asks for one.

**A browser has one sign-in open** (`auth/sign-in-attempts.ts`), so two answers under way cannot give it two accounts,
whichever lands last. Web gives the browser one nonce, for a day, and every start names itself under the nonce's hash in
`auth.verification`. A start ends the sign-in open before it. When that one has made a session the start does not bring,
its form was sent before the browser had the session, and nothing in it says whether the browser has it by now. The
session's first use does (`auth.session` `arrived`). A read of the API itself is none (`made` in `auth/index.ts`). One
not used yet ends there: its answer was still on the way. One in use stays, and a start without any session is refused
as `already_signed_in`: it was late, and whoever is signed in signs out first. Between the answer and its first use lies
one redirect (`/auth/callback` to `/setup/continue`), and a start that lands just then still wins, before anyone was
shown as signed in. A browser that lost its session but kept the nonce looks the same, so web answers that refusal with
a new nonce, and the next try goes through. A callback makes a session only while its sign-in is the open one, which is
asked and written under one lock. Signing out ends the open one first (`endSignIns`), so an answer still on its way
signs nobody in.

**A nonce lands in a browser once.** Web gives one only where the request brought none, and never sets it again
(`giveNonce` in web's `sign-in/sign-in.ts`). A form is sent only with a nonce the browser has, so the one answer that
gives it has landed before any session is made for it. Once another has taken its place, or a sign-out has cleared it,
no answer brings it back, and nothing made for it counts any more.

**A session works in the browser it was made for alone.** Until its first use it keeps that browser's key (`browser`), and
the request that brings it first says which nonce its browser has, or that it has none (the header `browser-nonce`,
`BROWSER_NONCE_HEADER`). The same nonce: the session has arrived, and nobody asks again. Another or none: something
happened in between, so the session ends and the browser is signed out (`arrive`). So an answer that comes late signs
nobody in after a sign-out, which clears the nonce, and none replaces the account the browser shows. A request that says
nothing about its browser signs nobody in and ends nothing; `auth.browser_unnamed` in the log then tells that a route of
web's forgot. Every read of a session for a caller goes through this (`readSession`, `asCaller`).

**The first use comes within the hour that the sign-in is known here** (`KEPT_S`, the browser's row in
`auth.verification`). Later nobody can say what else the browser did under the same nonce, so the session is refused as
one for another browser is, and the hourly session pass deletes those that nobody brought.

Two first visits at once are given two nonces, and the browser keeps the one that lands last. Web takes a form only with
that one, but a sign-in started with the first may be on its way. Its session ends at its first use. So do those of the
nonce the browser has by then, also when one of them signs in again or reconnects: their cookie has just been replaced.
A sign-in still open under that nonce goes on. In one browser with one nonce, the session a member signed in again from
ends at the new one's first use; web signs it out at the callback, and this does when that failed.

What remains: when the browser has had a third nonce since, the session whose cookie was replaced is not known here and
stays with no browser. It is listed with the member's devices, and they can end it there; else it ends by itself seven
days later. When the ended one's answer still reaches the browser after the newer one's, it carries a session that is
over: the browser is then signed out, not signed in as someone else, and its next start ends the session it lost. A
sign-in that began on a release without this has no name; it is taken while the browser has started none here.

**A reconnect's state has a version of its own** (2; a sign-in's is 1). A release from before reconnecting refuses it,
where it would otherwise finish as a new sign-in for a session that may be over.

A refusal or failure before step 8 removes the session and ends the new set alone. After it, only the old set is left to
end. What a process that dies leaves behind:

| It dies                    | The member's other browsers | What is left over                                                                       |
| -------------------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| before step 7              | work on the old set         | the new set at the server, whose tokens nobody has                                      |
| between steps 7 and 8      | work on the old set         | the same, and a session whose token no browser got: up to two hours, see below          |
| between step 8 and the end | work on the new set         | the old set, alive at the server until the hourly cleanup ends it (`grant.endReplaced`) |

A session left over so lists as a sign-in and counts as a browser still signed in, until the first hourly pass after its
hour deletes it (`arrived` is still false) and ends the grant if no other browser is signed in. A last sign-out
meanwhile therefore leaves the member's grant in place until then.

A failure whose outcome nobody knows, such as a lost answer to the write of step 8, ends neither set: the row in
`app.replaced_grant` exists exactly when the new one is stored. The cleanup asks a server that is away again every hour,
at most 50 in one run. It shares them out: one for each server (`server`, the issuer), then a second for each, and at one
server likewise for each account; the server and the grant longest without a try come first. It
notes the try before it makes it, so servers that never answer do not keep the others from their turn. Somebody with
many host names can still take many turns, as each is a server of its own here.

At most five grants of one account wait. When another comes, the oldest is forgotten in the same statement and stays valid
at its server until that server ends it; `oauth.grants_given_up` counts them. A last sign-out
puts its set there too (`retire`) before it asks the server, outside the account's turn: a set whose server is away can
only be ended from then on, never used. An account's deletion asks for each once and keeps none, so nothing of a deleted member waits here.

**A set is selected for at most seven days, and removed at the next hourly pass**, before that pass asks any server. So
the row is gone within about an hour of its time, or once the passes are back.

**A limit:** a grant whose server gave it, but whose answer or whose process was lost before the set was stored, is unknown
here. It ends at the server by the server's own rules.

**A set that does not open is set aside there too**, by a sign-in, a last sign-out or the hourly pass over sessions: its
ciphertext unchanged and still sealed to the row it came from (`stored_jwe`). It is ended like the others if it opens
while it is still selected, because the key is back or another copy has it. Each logs `oauth.grant_set_aside` once, as an
error with the reason, and every hourly run logs how many still wait (`oauth.grants_unopened`). With a wrong key for
everybody, that is one error for every member who signs in or out. What they store meanwhile is sealed with the wrong key:
keep it in the key ring beside the right one until `seal:rewrap` has moved those, or these members reconnect once.

A signed-in member whose grant ended reconnects (`grant.reconnect`) in the same order, but keeps their session. The state
names the session that asked, and step 7 makes none: it goes on only while this browser still holds that one, else
`expired`. So reconnecting never makes a session younger and confirms nothing.

An account's first sign-in goes in the same order. Between steps 7 and 8 it has a session and no set, which can do nothing
that needs the member's data server.

Without a lock, a last browser signing out at that moment could count no sessions and then revoke the set the new sign-in
had just stored.

So a sign-in (`during`, from step 6 on) and a last-browser sign-out (`exclusive`) each hold the account's turn until the
scope ends (`createSignInTurn`). It is the lease the library takes around every token read, held for longer, so it keeps
renewals out too and uses no connection while a member's server answers. Inside a scope, the library's lock calls for that account reuse what the scope holds, so one scope
takes its turn once however often the library asks. An `exclusive` scope's lease is renewed for up to five minutes. An account's
deletion holds an `exclusive` scope too, until its user is gone (`libs/auth/accounts.ts`), and stops before its next step
when `lost` says the turn went ([decision 0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)).

A process that is killed keeps the account's turn for at most 15 seconds, the length of a lease, as nobody renews it.
Whoever needs the turn meanwhile waits 10 seconds and then hears "try again" (503), which a page shows with a link to
do so; the next try gets it.

**The reads of one view of a page take one turn** (`atproto/oauth/view-session.ts`, `atproto/pds/view-reads.ts`): the one
their session is restored under. Each read then uses the credentials that turn brought, once it has asked Postgres that
their version is still the one stored. A sign-out, an erasure, a renewal or a sign-in elsewhere changes or
removes it, and the read goes the library's way, under the lock: it takes the new ones or sends nothing. So does a read
when they end within 40 seconds, when the server refuses them, or when the member is known to have moved, and so does
every request that writes. The end and the move are looked at after Postgres answered, as either can come meanwhile.
Without the lock a read stores, renews and deletes nothing. A call made as such a read sends nothing but GETs (`readsOnly`). A session that cannot be restored is tried once in a view,
and every read of that view over it fails alike; the next view tries again.

Once a call's time is over, `pdsCall` begins no restore: it looks at the time again after Postgres said whose account it
is, before it goes on with the session of a newer sign-in, and before a view's read is left to the library. A renewal
that has already begun goes on without its caller, and what it brings is stored.

Right before a refresh token is sent, a renewal asks whether it still has the lease (`renewals.ts`): a server that sees a token twice
ends the whole grant.

Holding it is not enough on its own. A lease ends when its process sleeps, and the work under it may run on; and
every other use of a token set, a restore or one call to the member's PDS (an `attempt`), has let go of it before it
deletes a set that failed. By then another replica may have finished a sign-in. So each scope remembers the versions it
read or wrote, by their ciphertext, and names them in everything it stores or deletes:

| Work                                      | May store over                                           | May delete                   |
| ----------------------------------------- | -------------------------------------------------------- | ---------------------------- |
| A sign-in that found a set                | only that set; not at all once it knows its lock is lost | its own                      |
| A sign-in that found none                 | nothing: it stores only where there is still none        | its own                      |
| A renewal                                 | only the set it read                                     | the same                     |
| A sign-out, or the deletion of an account | does not store                                           | the set stored when it began |

So a sign-in fails when the set it found is gone, because the member signed out or deleted their account meanwhile. They
can sign in again. A set that turns out dead and is deleted in that moment has the same effect.

A sign-out or a deletion never hands the OAuth library another set than the one it began with, or the library would revoke
it. If a newer set is stored at the end, it fails: a sign-out leaves that set alone, and a deletion is tried again. For
example:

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

When nobody signed in meanwhile, the same delete removes the set. The member's browsers stay signed in, and they reconnect.

A version alone does not tell whose set it is. A restored session signs every request with the DPoP key it was restored
with, while the library reads the stored token set anew for each one. Each sign-in makes a key of its own, and the PDS
takes a token only with the key it was issued to. So each request on a session names the session's key, and reading a set
of another key fails with `store.superseded` before anything is sent. The session neither spends nor deletes that set.
`pds-call.ts` then does this for the older call:

| When the second sign-in finished    | The older call                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| before its next request was sent    | restores the session once from the new set, and sends that request and later ones with it |
| while its request was on its way    | see below                                                                                 |
| again, right after that new restore | the caller hears "try again"                                                              |

A request that was already on its way can end in two ways. The sign-in asks the PDS to revoke the older grant, and the PDS
then refuses the request: the caller hears "try again". But the request may have been carried out before that, and the
library goes on with the sign-in when the revocation fails (`oauth-client.js`, `callback`), so the PDS may also still take
it. A second sign-in is therefore no promise that an earlier write did not land. Whoever hears "try again" after a write
reads first what is stored, unless `wroteNothing` says that nothing was sent or accepted.

Inside one sign-in, sign-out or deletion the library's calls take turns, although they share the lock. It would otherwise
answer a read with the result of another that is under way, and so hand an older session the new set.

A grant that is really dead still ends: its own session, or the restore from the new set, is refused, and the set goes.
A failure of the database is never a reason to delete: the stores and the lock turn an error they do not know into
`store.unavailable` or `lease.unavailable`, because the library reads a bare `TypeError` as credentials it cannot use. A
stored key that does not load counts as such a failure too.

### How long a renewal may take

A refresh token works once. From the moment it is sent until the new set is stored, stopping loses the login: when the
library cannot store the new set, it revokes it and deletes the old one. So the store keeps offering the new set to a
failing Postgres, for example while it restarts. The limits fit together like this, counted from taking the lease:

| When                     | What                                             | Limit                                                    |
| ------------------------ | ------------------------------------------------ | -------------------------------------------------------- |
| before the token is sent | look up the member's server                      | the library's 10 s; nothing is lost                      |
| the token is sent        | wait for the server's answer                     | 10 s                                                     |
| the answer is there      | store the new set, in tries of 2 s               | until 9 s after taking the lease, but at least 4 s       |
| storing gave up          | revoke the new set, delete the old one           | 2 s for the revoke                                       |
| meanwhile                | another replica waits for the lease              | 10 s, then its caller hears "try again"                  |
| at SIGTERM               | send no more refresh tokens, wait for those sent | 20 s for the whole stop; the container is killed at 30 s |

With a server that answers within five seconds, the other replica always gets its turn. A slower one can make it give up,
which costs a retry and never a login. The longest renewal after the token is sent is about 18 seconds, inside the 20 a
stop allows. If Postgres is away for longer than the table allows, the member signs in again.

A sign-out ends its browser's session first. It then ends the grant if no other browser of the account is signed in. If
it cannot take the lock, count the sessions or end the grant, the member is signed out all the same, and the hourly
session sweep ends the grant. The sweep takes up to 50 grants a run that no live session names: first those whose last
session it deleted in that run, then those stored more than an hour ago, the longest untried first. Ten of the 50 are
kept for these, however many sessions ended.

What a sign-in beside the deletion of its account does is under [Account erasure](domains.md#account-erasure).

unset's grants on communities (`libs/postgres/group-grants.ts`) follow the same rules in a smaller form. A renewal
replaces only the grant it read, within the limits above, and deletes no other. Today nothing renews one: they are saved
when a community is founded, and revoked when the member leaves the community or deletes the account. The save is tried
for 4 s, because the community already exists by then, and is refused while the founder's account is being deleted. A
grant that could not be saved is revoked at once, or by the same job as the others if the host does not answer.

One that does not open is never deleted for it. As its member leaves or deletes the account it moves to
`app.group_grant_end` still sealed to its old row, so `seal:rewrap` counts it as failed for the 24 hours it is kept at
most.

Tests: [`member-grants.integration.test.ts`](../src/wiring/member-grants.integration.test.ts) with two processes' wiring on
one database, and [`outage.integration.test.ts`](../src/libs/postgres/outage.integration.test.ts) for the errors.
[`second-sign-in.check.ts`](../src/wiring/second-sign-in.check.ts) runs second sign-ins against a real PDS, every night (`bun run check:fence`).
Specification: [OAuth for AT Protocol](https://atproto.com/specs/oauth).

### How a token set is stored (`libs/postgres/jwe-row.ts`)

The OAuth state, the members' token sets and the community grants are each a JWE in the column `jwe`, bound to their row.
The header names the key by the start of the key's own hash, not by its name in the keyring file, so a wrong key reads as
a missing one. Neither deletes a row: the call answers `store.unavailable`, and the member can try again.

`sealed`, the column of the releases before, stays for as long as one of them may run again. This release writes a mark
there that names no key, new with each write, and it is the version a renewal compares.

| Who reads                | what                   | gets                                                                        |
| ------------------------ | ---------------------- | --------------------------------------------------------------------------- |
| a release before         | a row with a mark      | "try again"; the row stays. A sign-in there writes over it                  |
| this release             | a row without a mark   | `store.old_format`: the member signs in again, which replaces it            |
| this release, going on   | a state without a mark | nothing: that sign-in is `expired`                                          |
| this release, at erasure | a grant without a mark | nothing to revoke: it is deleted, and lives at the server until it runs out |

So the first start of this release asks every member to sign in again, and going back answers "try again" to whoever
signed in since. A community grant is made when the community is founded, and a sign-in does not make it
again. A later migration drops `sealed`.

## Founding a community (`libs/atproto/group-host/provision.ts`)

The group host starts groups only for its founders and takes unset's word for who one is: an admission unset signs with
its `#atproto` key. For the signed-in member, unset:

1. asks the member's PDS for service auth to the host, for `redeemAdmission` and for `provisionGroup`, and reads the
   host's metadata, so that all it needs is at hand before the next step;
2. redeems its admission for them (`org.atgrp.internal.redeemAdmission`; a founder already is answered the same);
3. calls `org.atgrp.internal.provisionGroup`, open to anyone who asks to join, as an OAuth client: the member's service
   auth names the founder, and the body carries unset's client assertion with a DPoP proof, as at the host's token
   endpoint. The answer holds a token response for the new group, kept as the member's grant on it;
4. ends the founder status the admission gave (`org.atgrp.internal.removeFounder`, by unset's own service auth, which
   the host takes from its operators), whatever step 3 did, and also when step 2 got no answer. The host ends anyone's
   status when asked (group-host v0.13.0 `founders.rs` `remove_founder`), so unset first reads in its list of founders
   that unset's own admission gave this one; someone who was a founder before stays one. A member founds through
   unset and its checks, not by calling `createGroup` on the host directly. Their groups stay.

The status is for the whole host, so between steps 2 and 4 the host also takes a `createGroup` of the member's own. If
the host does not answer step 4, or not who let the member in, or the process stops before it, a job ends the status
later (`community-founder-ends`, every five minutes): it asks the host for its founders
(`org.atgrp.internal.listFounders`) and ends each that unset's own admission made more than two minutes ago. unset
stores nothing for this, and leaves those an invite code or another operator admitted. Of a list longer than 1,000 the
rest is not read, and the log says so (`community.founder_kept`, kind `FounderListCut`). Limit: reading who let someone
in and ending it are two calls, so a status another operator gives in between goes too.

The DPoP proof and client assertion come from the OAuth library's own `OAuthServerAgent`, extended only to post to the
XRPC route and answer its nonce challenge. Its token set is checked as `exchangeCode` checks one: the group's DID must
name this host as its authorization server.

## Whether a community is the host's (`libs/atproto/group-host/hosted.ts`)

The host is the authority on its own groups, not on who anyone is. unset shows a DID as a community only when the DID's
own document names the host as its data server, and its handle and DID name each other; the handle shown is that one, not
the host's word. This holds for a community's page and everything under it, its pictures and avatar, the list anyone can
find, and a member's own list. The shared identity resolver does the lookups and keeps them five minutes, so a new handle
may take that long.

While a lookup gets no answer the community is unavailable (`host_unreachable`), never "not found"; if only its handle
cannot be asked for, the name it was last verified under is shown for up to an hour. A member's own list asks for ten at
a time and waits three seconds in all. It leaves out what it could not check and says that it goes on (`more`), and fails
only if nothing could be checked.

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

Some of what a page needs happens in other places than Postgres: at the member's PDS and in
their audiences' spaces. A request does it at once when it can. What is left goes to the job `page` (`modules/page/jobs.ts`), which works
inside the API.

Four tables remember what is left; the queue holds DIDs and nothing else.

| Table                  | A row means                                                                                    | Ends when                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `appview.page_change`  | Look at this page                                                                              | A try that began after the last ask found it right                 |
| `app.page_narrowing`   | A change to fewer people is unfinished, or was finished                                        | [Its own states](domains.md#changes-to-fewer-people)               |
| `app.page_unpublished` | The audiences' copies may differ from the page, or a picture is still to leave the repo        | [A publication finished](domains.md#copies-the-audiences-are-owed) |
| `app.access_ended`     | What a member ended is not in the records yet, or a list someone was put on is not checked yet | [The records say the same](#what-a-member-ended)                   |

```mermaid
flowchart TD
  I[The indexer sees a level change] --> P[(appview.page_change)]
  R[A request leaves something undone] --> P
  R -. prompt, after the commit .-> Q[BullMQ job page, id: the DID]
  L[Look: every 5 s and at start] -- unfinished narrowings, owed publications --> P
  P -- pages that are due --> L
  L --> Q
  Q --> T[A try: count it and set the next one, take the page's lease, do the work]
  T -- all done, and nobody asked since --> X[Delete the row]
  T -- anything left, or the process died --> P
```

- **A try is counted before it starts,** and the same statement sets the time of the next one: 30 seconds later, then
  twice as long each time up to 64 minutes, and six hours from the 30th try. A process that dies has therefore failed
  like any other, and no lease has to run out first.
- **A finished try deletes only the row it began with.** Each ask and each try gives the row a new `version`. An indexer
  or API from before that column changes only `due_at`, so that is compared too.
- **Nothing is let go.** From the eighth try `page.stuck` is logged as an error at each one, and `pagesStuck` in `/health`
  counts the pages that have come that far. The page is done as soon as what stood in its way is gone. `owed_since` says
  since when it is owed something, and `pagesOldestS` is the age of the oldest, so looks that fail show too.
- **A page with only pictures left** to take out of the public repo ([Pictures of a moved
  card](domains.md#pictures-of-a-moved-card)) is tried like any other for a day, as the cause may pass. From the 30th try
  it is tried a day later, then twice as long each time up to 32 days, and is no longer in `pagesStuck` and
  `pagesOldestS`. It never logs `page.stuck`; `page.pictures_public` says how many pictures stay and why, and
  `page.sync_failed` for how long. A save or anything
  else that asks for the page has it tried at once. The member's pictures page says which picture is still public, except
  one unset cannot read, which it does not list; a picture that no try can move is logged with the reason `stays`.
- **A member with no session** has nothing done with their grant. Their page's level is read in public, and when nothing
  private is left to do the row goes. A change to fewer people or a publication that is owed waits for their next sign-in,
  logged as `page.sync_waits`. The try notes that in `sign_in_awaited`, and only then are `pagesStuck` and `pagesOldestS`
  without the page, until something asks for it, it is tried again or the member signs in. Neither counts their page
  once it was closed because nobody could read it for a day: nobody is shown it, and a PDS may be gone for good.
- **A member whose account is inactive** gets only what takes away: withdrawals, deletions and moves to fewer people. Before
  anything is opened to more people or published, the try asks whether the account is active
  (`libs/postgres/inactive-accounts.ts`), and again before each write that gives an audience more. A choice of who sees the page
  asks the same once it has the page's turn, and right before it writes a level for more people; one for fewer goes on. What it keeps back stays recorded, the try ends as `page.sync_waits`, and the
  counts leave the page out as above. When the account is active again the same statement queues the page
  (`libs/postgres/account-checks.ts`), and that try does the rest.
- **A member being erased** gets no new row, and a row they have waits. Whether they still may be worked for
  (`libs/postgres/eligibility.ts`) is asked again, with the lease, just before each request that writes to their PDS, one sent
  again included (`pds-call.ts` `underLease`). Once shutdown begins, no further write starts either.
- **The page's lease is held throughout** (`shared/documents/page-lease.ts`), for five minutes at most. A try waits 20 seconds
  for it, longer than a killed process's lease lasts. A process that lost the lease is refused by the
  [spaces' fence](../../../docs/decisions/0024-a-fence-orders-writes-to-a-members-spaces.md).
- **What one try does** (`modules/page/page-job.ts` `syncPage`): it finishes unfinished changes, records the level
  the page record holds, moves the cards
  that level puts elsewhere, reading public pictures through the same Ozone check as the API, and publishes the audiences'
  copies when a card moved or a publication is owed.
- **The page record is read from the public repo** when the member's grant does not read it. A page nobody can read keeps
  its level for a day from the first try that failed (`unread_since`). Then it is closed to everyone but its owner
  (`page.closed_unread`) until it can be read. When the index has it for fewer people than the recorded level, it is
  held to that from the first such try on. The index never opens a page: what Tap delivered can be late, cut down to what
  can be stored, or from a repo that was put back since.
- **A level is recorded in one statement** (`libs/postgres/authorizer.ts`), and the later read of the page record wins. A
  level whose own record has not confirmed it opens the page to nobody else.
- **A look that fails** is logged as `page.look_failed` and is not counted in `jobsExhausted`: the next one is five
  seconds away.
- **What the index cannot vouch for is looked at once a day** (03:30 UTC) and at each start: a page the index does not
  have, one whose host does not serve the account, and one whose level its own record has not confirmed, which Postgres
  keeps closed to others until it was read. A change to any other page is found by the comparison of the index with each
  PDS, once a day and after Tap's channel opened (`libs/tap/index-comparison.ts`). When that cannot read a member's
  repo, or finds it at an earlier revision than the page the index has, it queues their page here. An API that reads no Tap has no
  comparison and looks at every signed-in member's page. The same run logs `authz.levels`; its `unindexed` is how many
  members' pages the index does not have.
- **Accounts are asked about at their own PDS** (`modules/account/account-checks.ts`), up to twenty every ten seconds: one
  reported active again at once, and every member's once an hour, which finds a change Tap did not tell of
  ([how long a status can be wrong](../../../docs/trust-boundaries.md)).

[`page-job.integration.test.ts`](../src/wiring/page-job.integration.test.ts) kills, pauses and doubles the process, empties
the queue and shifts the clock. It runs against a real PDS when `SPACES_PDS` names one.

## Graph work

Follows, friendships, requests and blocks live in the members' own spaces, and so does what must still be sent: a
delivery stays in its sender's private space until it has arrived. `app.graph_due` in Postgres says whose turn it is, when, and where the last
visit stopped in their inbox. The `graph` job (`modules/graph/jobs.ts`) makes the visit; it works as [page work](#page-work) does,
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
  the member back sooner, on purpose: a member whose space host is away would otherwise be visited at every notice. One
  cut short because the process stops did not fail, and is due at once. Nothing is given up, and `graphOldestS` in
  `/health` is how long the member owed a visit the longest has been.
- **A follower whose server is away fails no visit.** Somebody ended their follow, or was being let in, and only their
  own record says whether that holds. Their server alone is asked again after 30 seconds, then twice as long each time up
  to an hour (`modules/graph/place.ts`), and the member stays open to what everyone else does. A visit that comes sooner,
  whoever caused it, does not ask that server about the follow and leaves its time as it was. A time is dropped only at the
  end of a visit that failed nowhere. It still reads what the
  follower left in the inbox, as it does for every writer. The times lie in the row's `place`, for at most 100 followers
  of a member, each under a digest of the two DIDs. A friend's notice that needs a read of their server still fails the
  visit.
- **A visit ends only what it began with.** Each ask and each visit gives the row a new `version`, and the visit under way
  keeps its version in front of the place (`version|place`). An ask meanwhile leaves the member due; a visit that was
  overtaken changes nothing.
- **A request asks first** (`modules/graph/publish.ts`): before it changes a relationship or the public copies, it asks
  for a visit in a minute, and takes that back once everything is done. A request that is cut off is therefore finished
  without the member.
- **Everyone is looked at** at each start and once a day (04:00 UTC), or every ten minutes when space hosts cannot tell
  of changes (`SPACE_NOTIFY_KEY` is not set). This finds what no callback told of.
- **The member's lock** is the requests' own, held on a connection of the job's pool for as long as the visit takes
  ([decision 0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)). Before each request that writes and each notice the
  visit asks whether it still holds it, whether the process is stopping, and whether either member is being erased. If one
  says so it writes nothing more, and the next visit starts from the records as they are then. The lock is held while
  servers answer, so another change of the same member can wait for a slow one; a block is on record and holds meanwhile.
- **A visit to a member whose account is inactive only takes away.** It finishes what was ended, sends and applies endings
  and removes stale list entries and public copies. It lets nobody in, sends no request or acceptance, adds no public
  copy and makes no inbox. Whether it is active is asked again before each of these, and under the lock, since a visit
  waits for that and for other people's servers; so is what a member asked for themselves. All of that is still in the members' spaces when the account is active again, and that asks
  for a visit at once. Nobody can follow the member meanwhile.

### What a member ended

Taking someone off the people chosen or the followers, unfollowing, withdrawing or ending a friendship, and
blocking is recorded in `app.access_ended` before anything else
([0025](../../../docs/decisions/0025-ended-access-holds-before-the-records-say-so.md)). `modules/graph/ended.ts` says who
is kept out by a row, `modules/graph/removals.ts` finishes it, and `libs/postgres/access-ended.ts` stores it.

- The row, a visit in a minute and a new version of the page are one transaction, made before the lock is asked for.
- The request then changes the records under the member's lock. When that fails it answers `waiting`, and the visit goes on.
- Until then every read of a relationship holds to the row: whose page someone may read, both sides of a follow, who
  counts as a follower and the public copies.
- Each ask gives the member who made it a new version, in `app.page_narrowing` under `/ended`, which stays when the row is
  gone. A step that lets someone in reads both people's versions before it waits for the lock and compares them inside
  it. So what was asked for last holds even when it is finished by then. An unrelated end by one of the two in that moment
  stops the step as well, and the member tries again.
- `admit` (`modules/graph/context.ts`) is the only way onto a list; the type of `members` has no `add` for anything else.
  In one transaction it compares the versions once more, sees that neither account is erased, and writes a row
  `admit_followers`, `admit_friends` or `admit_chosen` with the list's owner as `actor`. After the write to the list it
  forgets the row, or takes the person off again when the row is `stale`.
- Each ending makes the rows it contradicts `stale`, in its own transaction (`GIVES_UP` in `contracts.ts`). A `stale` row
  closes that list to that person like an ending. One that is not stale changes nothing for readers.
- A row that stays was left by a process that died, by an answer that never came or by a write that was sent twice. The
  owner's next visit reads the list and both people's records and takes off who is not wanted. The write may still land,
  as a PDS goes on with one whose sender is gone. So the row stays, and the list is looked at again 45 seconds, ten minutes
  and a day after the write began (`LOOKS_S`). The last of these forgets the row, unless it was ended meanwhile.
- The row of a new follow also stays until its owner was told of it, or it is known that they are not to be: they blocked or
  muted the follower, were blocked by them, or the follower's account is inactive. When that cannot be read, or the notice
  cannot be stored, visits try again every ten minutes, for a week after the follow.
- Which record the member meant is read before the ask is recorded and kept in the row's `record`. Every try leaves any
  other record alone, whatever its date. The read waits two seconds at most; without it a record made after the ask is
  another.
- What the other person writes never decides who stays on the member's list. A data server keeps any id and any date, so an
  id is taken only when it is 1 to 128 printable ASCII characters (`idOf` in `modules/graph/types.ts`), and a date later
  than now, or none, becomes now in the member's own record (`datedBy`).
- Ending a friendship or a request also ends every approval of the two that is still in the member's journal, under
  whichever id (`endEvery` in `modules/graph/friendships.ts`). Where only the name is known, because the member's own record
  is gone or could not be read in two seconds (`named`), it ends that friendship alone, and an approval of a newer request
  goes on. Such a name never takes the place of an ending that is not finished yet.
- One ending that throws holds up no other of the same visit.
- Asking again for an unfollow whose own record is gone keeps the record named before, so the other member's list is still
  seen to. A block or unfollow asked for again also keeps that the other person is still to be told (`TO_TELL` in
  `contracts.ts`), unless it is about another record. When the two run at the same moment, the earlier one notes it with
  the later one's row.
- When a removal is done but a later step needs a new sign-in, the answer is that sign-in alone and does not say that the
  removal holds. Saying both needs a new field in the answers of blocks and relationships, and words for it in web.
- PDS 0.6.0 takes no condition on a write to a space (`swapRecord` is not read by its `space.deleteRecord`, `putRecord` or
  `applyWrites`). A record that another app writes between the last read and the delete goes with it.
- An unfollow deletes the member's own follow first, having kept in their records whom it tells. Whatever a removal asks
  of the other person's server comes after the member's own part and gets three seconds a call while the member waits
  (`briefly` in `shared/change-time.ts`); the visit gives it longer. A server that is not ours is asked in a turn of its
  own (`modules/graph/own-part.ts`), once the lock was let go and taken anew. Until that visit a new follow of the same
  person can fail as if their server were away.
- Right before it deletes a follow, an unfollow reads it once more, leaves a newer one alone and deletes nothing when it
  is gone.
- An unfollow is finished once the other member's list no longer names the member. When their grant cannot see to that,
  the row is `settling` until their own visit has.
- A notice that an inbox refuses for good, or whose server has not answered for a week, keeps nothing going: the list
  decides, and a row never ends because it is old.
- Neither person's erasure can miss a row: both take a short lock on the account in one order, and nothing is recorded
  about an account that is erased or being erased. The end is then carried out at once or fails.
- Whoever was taken off the followers may follow again at once, which ends the removal.
- Whoever is put back on a followers list for a newer follow found in their records is so only when that follow is accepted
  and has a date that can be read (`followsSince` in `modules/graph/ended.ts`).
- A follow made in another app after an unfollow, before that is finished, is a `conflict`: the record stays, and through
  unset it counts for nothing until the member follows, or unfollows, again. A friendship is the same, and the other person
  is off the friends list. The answer is `waiting`, not done, and each visit tries again.
- A friendship that ended is `settling` once the member's own records say so, by the id of its request, until the other
  member's records do. A new request is a new friendship and is not held up. The other member's visit ends their side
  from the row when the notice did not.
- A block is three rows in one transaction: the block, the member's unfollow and the end of the friendship. Each is
  finished by itself. While the block's row stands every read of who is blocked counts it, so it hides what a recorded
  block hides and in the same direction. The blocked person's new follow or request is answered as anyone else's, as after the block: by the member's
  setting for requests, and by whether their server can be reached.
- An unblock finishes the block first, and then brings back what it always did.
- The chat side of a block follows once the person is off every list, in the same turn. Until chat has it the block's row
  stands with nothing else left to do, and the member's visits ask chat again. The member hears that the block holds and
  something still waits, never that it failed. An unblock does not wait for it.
- A block asks only the member's own server until the person is off every list. Telling them that they follow no more
  comes after, and the row notes that it is owed.
- Whoever is taken off the followers for a follow they ended may have followed again meanwhile. When their server cannot
  say so, they stay off, and their ending stands as `settling` until it does. A newer follow lists them again then,
  unless either of the two ended anything since.
- A visit finishes what its member ended before it does anything else.
- Each look at who is due adds members whom something unfinished waits for, who have a grant but no visit. That is how one
  who signs in again after losing the grant is found.

[`graph-job.integration.test.ts`](../src/wiring/graph-job.integration.test.ts) kills and doubles the process, empties the
queue, takes the other member's host away and shifts the clock.

## Plugin events

When a member saves their profile, each of their plugins that asked for the event runs, by the job `plugin-event`
(`wiring/plugin-events.ts`, `modules/plugins/plugin-events.ts`, `modules/plugins/events.ts`).

```mermaid
flowchart LR
  A[The member saves their profile] --> B[One job for each installation that holds the event]
  B --> C{When it runs: the same installation, on, granted?}
  C -- no --> D[Nothing runs]
  C -- yes --> E[The plugin runs, each call held to that same permission]
  E -- cut off, or no answer from the runner --> F[Retry: 1, 2, 4 and 8 s later] --> C
  E -- ended, with an error or without --> G[Done]
```

- **The job's id is the event:** its name, its time, the plugin, the installation's version and the member. No permission,
  value or profile text travels in it. `once: true` makes the id one delivery: asking for it again while it waits, runs
  or is kept as finished adds none. That memory is the queue's and [ends](#background-jobs-libsvalkeyjobsts).
- **Many saves wait as one event.** While an event waits, for its turn or for another try, it stands for every later save
  that would reach the same installation (`alike`): its run reads the profile as it is then. A save made during a run gets
  one more run afterwards, with the time of one of them. So one member has at most one event waiting for each plugin, and
  others do not wait behind their saves. When a run was cut off after it sent a notice, the save it then also stands for
  brings no second one.
- **A queued event is tried several times and may arrive more than once.** After the fifth start that could not finish it
  is given up, which `jobs.exhausted` logs. A process that stops after the plugin finished, but before the queue noted it,
  leaves the job to run again, so a plugin can see a finished event twice. `docs/plugins.md` tells authors.
- **A notice is not sent twice for one event,** which is what a member would see of a repeated run. A notice without a
  `dedupeKey` is stored under the event, its time and its place among the run's notices, and Postgres keeps the first. One
  with a `dedupeKey` replaces the earlier one, so it stays one entry but is unseen again. A notice the member dismissed
  before the repeat comes back, as its row is gone. A repeated bookmark adds none, as
  its record key comes from the event; one the member removed before the repeat comes back, as nothing remembers it.
  Stored values are the plugin's own to keep right.
- **An event is for one installation.** The job runs only while the installation still has the version the event was
  raised for. A plugin removed and installed again, or saved with other permissions, never gets an older event.
- **Permission is read when the job runs,** and every call the plugin makes is checked against the installation the run
  began with. A member who takes a permission away and gives it back during a run gets a new installation version, so the
  old run stays ended.
- **Events are best effort.** One raised while the queue is away is logged as `plugin.event_raise_failed` and dropped;
  the member's own action has already succeeded. `plugin.event_failed` is a run that ended with an error, and
  `plugin.event_unreadable` a job whose id names no event this build knows.
- **At most two run at once** in one API process, which leaves places for runs members start themselves.

A member's stored values are one object per plugin (`libs/plugin-data`). A write replaces only the copy it read, so one
that reaches the store after the plugin was removed is refused. The first write makes an empty object to replace, asks for
the permission again and only then sends the values. The empty object can still arrive late. It holds no value of the
plugin's, but its name holds the member's DID, so the hourly job `plugin-leftovers` (`wiring/plugin-leftovers.ts`) deletes
the values of erased members again, the earliest first. Each stays due until that has succeeded a day or more after they
were erased (`app.erased_member.settled`), however long the queue or the store was away. The erasure deletes the
installations, so it keeps their plugins' names with the member (`app.erased_member.plugins`) until then: the catalogue
lists only the packages it can read now. `leftoversOverdue` in `/health` counts those not cleaned after 7 days.

A clean-up's lock goes with its connection, and by then the member may be back and have stored new values. The store
cannot join a transaction, so each delete names its copy: a clean-up reads the copy's ETag, then asks Postgres whether the
erasure (or the removal of the plugin) it works for still stands, then deletes with `If-Match`. An account can store
nothing before its DID is off `app.erased_member` and `app.erasure_pending`, so a copy read before that answer is the
old account's, and one stored since has another ETag and stays: the store answers 412 (measured on RustFS 1.0.7).

[`plugin-events.integration.test.ts`](../src/wiring/plugin-events.integration.test.ts) stops, kills and doubles the
process, takes the queue away and changes permissions during runs.

## Work queues and events between services

Work passes between processes through two queues: `appview.page_change` (indexer and API to the API's page job, [page
work](#page-work)) and `appview.comparison_due` (whoever reads Tap to the API's comparison, [the index in the
API](#the-index-in-the-api)). There is no outbox or event bus. A new queue follows the same rule:

- Delivery is at least once. A consumer can see the same work twice, after a crash, a deploy or a slow run.
- Each consumer is idempotent by its key: the DID for both, and the record's `rev` for the indexer
  (`src/libs/postgres/appview-ingest.ts`).
- A consumer claims work and deletes it only once the work is done, and only if nobody asked for it again meanwhile.
- Every drop is logged with an event code and counts, never a member id.

## AppView indexer (`libs/tap`)

The process stays until N34 has landed ([what changes](../../../docs/current-status.md#rules-that-are-changing)).

`src/indexer.ts` runs from the API image as its own service, with its own configuration (`indexerConfig`) and
Postgres role `indexer`. It reads Tap's channel (Bluesky's `indigo/cmd/tap`: it follows members' repos, checks
signatures and structure, backfills a repo when it is added and resends each event until it is acknowledged) and keeps
`appview.record` and `appview.account` in step with members' public `sh.unset.*` records
(`libs/postgres/appview-ingest.ts`). The API's routes read the index; the indexer answers no request.

- The index is a projection, never the truth: the PDS is. Any of it can be dropped and filled again from Tap, and no
  fact goes into `appview` that a member's repo does not hold.
- Role `indexer` sees schema `appview` and, in `app`, only the DID column of `app.erased_member`. It may also ask
  `app.hold_account`, so an erased member's records are not stored again.
- Only the types in `libs/tap/public-records.ts` are held: those a member writes to their public repo for anyone. A
  type meant for a space, such as a block, is refused if someone publishes it, and a comparison removes a copy from
  before.
- An event is acknowledged only once stored. One the index can never hold (over 1.5 MiB, failing its `sh.unset.*`
  lexicon, a collection that is not public, or text Postgres cannot hold) is refused before it is stored, acknowledged,
  and logged by reason, never by content. A refused
  record still deletes its earlier copy, one too large to parse too: Tap writes which record it is before the record
  itself. A refused main page is stored as written, since a missing page reads as public and its `visibility` must
  apply. One that cannot be read, being too large or without a record or CID, is stored without a CID and with a
  level nobody knows, so only its owner sees it until its next write or the next comparison. Limit: which record a too
  large one is about is read from the order Tap's pinned version writes its fields in, so look at `event.ts` when Tap
  is updated: in another order such an event is acknowledged and its earlier copy stays until the next comparison.
- An event the database refuses, for any reason, is never acknowledged. Tap sends it again and holds back what comes
  after it for that account alone; everyone else's events go on. The first failed try is logged (`index.store_failed`, with the
  SQLSTATE), and the later ones as a `count` each minute. The account is due to be compared with its PDS 30 seconds after the first failure,
  and again for as long as the event fails, however often Tap sends it. The wait doubles from one look to the next, up
  to 8 minutes, and starts over once the event is stored or another process reads. The page job looks at the account's
  main page then too (`appview.page_change`), also when a try at it is running, and where nothing compares the index.
  Limit: while an event keeps failing, a main page made private in another app can be shown for up to about eight minutes
  longer.
- Tap forgets a member who deleted their account. The deletion writes the DID to `appview.left_repo` in its own
  transaction and never waits for Tap; twice a minute the reader has Tap remove the repos named there
  (`libs/postgres/left-repos.ts`). Tap has no list of repos to leave out, and takes a repo again at that account's next
  write to its PDS, in any app. The index stores nothing of it, and Tap is told again at the next look.
- Once the member is back, and their row in `app.erased_member` gone, Tap is told to remove the repo and to follow it from
  the start. Tap may carry out a removal long after the reader gave up on its answer, so the reader goes on asking Tap
  about the repo (`/info/<did>`) and adds it again if it is gone. It stops ten minutes after the repo was added, and not
  before Tap has read it whole and something of it has come in. A removal Tap carries out later than that is not noticed:
  Tap then follows the repo again only at the member's next write. One account Tap refuses or does not answer for holds up
  nobody else, and a round of asking ends after ten seconds; the next goes on from there.
- Writes are idempotent and an older revision never replaces a newer one: Tap delivers at least once.
- A record deleted since does not come back when Tap sends an older write of it, again after a restart or under a new
  number as it reads the repo afresh. `appview.deletion` keeps the revision of each account's last delete, and a write at
  or below it that adds a record is stored `unconfirmed`: every read of the index takes it for missing, so a page asks
  the member's PDS, and search leaves its owner out. So is one added for a member who came back, or whose repo Tap
  is told to read anew (`appview.left_repo`), when it is older than the moment Tap was told, by the clock of their PDS.
  Once Tap follows such a repo again, the revision it has read it up to takes the place of that of the last delete. A card
  the index shows is never hidden by the same version of it; another version of that age takes its place unseen. Why it is so is in
  [0029](../../../docs/decisions/0029-the-index-remembers-up-to-where-it-knows-what-is-deleted.md).
- A new card is seen at once, but for one written in the same commit as a delete that came in before it. That one is seen
  once its PDS confirmed it: 5 seconds after it came in, at the API's next look, which is every 10. Where the card came in
  first it is seen at once.
- An account with an unconfirmed record, and one whose repo Tap read afresh, is noted in `appview.comparison_due`, in
  the transaction of the write: due 5 seconds after the first such event, or 30 for a repo read afresh. More events do
  not put it off, and do not shorten the wait for a PDS that did not answer. Whoever reads Tap writes it, and the API
  does it.
- One process reads the channel at a time (`libs/tap/index-reader.ts`). It holds a lock in Postgres for as long as it
  reads. Any other one waits for the lock and takes over when the reader stops or its connection ends; what was not
  acknowledged comes again. Each reader begins a new turn (`appview.reader_turn`), and each write locks and checks that
  row in its own transaction, as a lease does for its work. So the next reader begins only once a write in hand has
  landed, and a write of an earlier turn that comes later is refused. A turn is begun only from the one read while the
  lock was still held, so a process that lost the lock meanwhile cannot end the turn of the one that has it now. A
  process that is frozen but still connected keeps the lock until it is killed.
- A connection is given up when Tap does not open it, or does not answer a ping, within 30 seconds: a frozen Tap keeps
  its connections open. The health check fails 3 minutes after Tap last answered or an event was last stored.
- Nothing more is stored from a connection once it ended, since Tap sends what was not acknowledged again, in order. A
  stop, or a new connection, first waits for the event in hand. While 100 messages wait for the store, the rest stay with
  Tap.
- A member is an account with a `sh.unset.actor.profile/self` record, read from the index and else from its own server
  (`libs/atproto/public-profile.ts`). One whose record cannot be used is a member without a name; one that could not be
  read is unknown, never a member who left. A sign-in or a chat account makes nobody a member: `libs/postgres/known-accounts.ts`
  tells of those, for the identity cache and for endings, which finish for someone without a profile too.
- An account its host reports inactive is hidden at once: page, bare page, pictures, avatar, search, plugins and agents
  answer as for an unknown account, except the page and its pictures to its own member. Signed in, that member keeps their account (security,
  notifications, export, deletion), the sight of their own page and its pictures, signing in again and leaving a community. Until the
  account is active again every other route that is not public refuses them (`shared/http/route-guards.ts`), Chat's
  aside, no plugin may do anything for them, and they read others' pages and communities' pictures as a visitor does
  (`libs/postgres/authorizer.ts`, `shared/authz/public-page.ts` `readsAs`). An event that says it is active again does not show it;
  the page job first asks its PDS (`com.atproto.sync.getRepoStatus`, `libs/postgres/account-checks.ts`), and the
  answer counts only while the stored status is the one it asked about. A sign-in asks again too, and so does the hourly
  look at every member's account, which can also find one inactive. An account Tap never
  reported keeps the read from its PDS, once the PDS says it is active.
- The index is believed only of an account whose PDS is in `INDEXED_SERVERS` now, those Tap hears. Of any other, a member who
  moved away among them, it can hold what was there at the move for ever. Their page, cards, card pictures, name and listing
  are read from their PDS at each visit, once it says that it serves the account, and refused as `unavailable` while it does
  not answer; what the index knows of the repo's revision still tells a PDS that is behind. An account the index has as
  inactive stays hidden until the hourly look has asked its PDS. A move counts within `IDENTITY_CACHE_TTL_S`. People search leaves such an account out, and anyone
  whose PDS cannot be told now; it asks about the 24 people of a page at most, from the same cached document as their handle.
- When Tap reports an account inactive, and when the daily comparison finds one on another server, its rows are marked
  `unconfirmed`: it may be changed where nobody here hears of it. They are confirmed as any other, by the PDS the account is
  on, and never by a server that is not in `INDEXED_SERVERS`: the one that is read is the one that is looked up in it, and
  a failed look-up confirms nothing. Marking them voids an answer that is under way (`comparison_due.version`). An inactive
  account is not asked about; one that is active again is, 5 seconds after Tap reports it. An account the
  comparison marked is asked about again after a minute, then ever less often, up to six hours apart, so search can find it that much later.
  A row so marked loses the proof that Tap saw it written: a page its member had closed here and opened in another app is
  closed again, and they are asked (`shared/documents/put-back.ts`).
- A read the index cannot answer is `unavailable`, never a read from the PDS instead.
- A main page (`sh.unset.actor.page`, `self`) whose `visibility` changed is queued in `appview.page_change`, in the
  same transaction as its write, for the page job. Only `sh.unset.*` collections are indexed; space records never
  come through Tap.

### The index in the API

`libs/tap/public-index.ts` always has what waits to be confirmed looked at, by the job `index-confirm`
(`libs/tap/index-confirmation.ts`), which needs no further login. It asks the member's PDS for up to 25 records one by one,
for more by listing their collections, and passes on the CID that is there. All of an answer is from one PDS, whose repo
was at one revision from the beginning to the end; anything else is thrown away. The database function
`appview.settle_unconfirmed` shows the record when that is the one Tap sent, deletes it when the PDS said that there is
none, and leaves it unseen when there is another version. The revision the repo was at as the PDS was asked goes with it:
from there on a record that is gone is known to be so, and a PDS that is behind the account's last delete shows nothing.
Nor does it take away the main page (`sh.unset.actor.page`, `self`), which would read as public then: that stays, unseen,
until the PDS is not behind. A visit that finds such a page asks the PDS for its repo's revision first, and answers
`unavailable` while that is before the page's own or the last delete's; its owner is shown what their PDS has.
It touches no record that is not marked, and none once Tap has sent another since the PDS was asked. The API cannot write the index in any other way, but the database does not check
what it says: that the PDS was asked, and what it answered, is the API's word.

A PDS that does not answer is asked again after a minute, then after twice as long each time, up to six hours, and the
card stays unseen until then. One look takes 20 accounts: 5 that are due the longest, whatever for, then those with an unseen record first.
A look is asked for no sooner than nine seconds after another, whichever copy of the API starts or looks. That is between
the requests: where the queue is behind, two may run close together, on different accounts.
Two accounts are read at once, of one server only one
(`libs/tap/index-reads.ts` `serverTurns`), so a slow server holds up its own members alone. The hosts in `INTERNAL_HOSTS`,
our own PDS, may have both places. One run settles every record of an account that waits. Of an account whose collections
are too long to list whole, 25 of them, any, are asked for at each run; the next comes soon when one was settled.

Where the PDS has another version and Tap never sends that one, the card stays unseen in the index: a page asks the PDS
and shows it, search does not know it. The log says so (`index.record_changed`, with how many), at each try, which come
ever less often, up to six hours apart. The comparison below puts the right version in. Without it that lasts until Tap sends the card's next version.

Two more parts are off by default.

- **Comparing** needs `PG_INDEXER_PASSWORD` alone and works beside the indexer process. It does what
  `index-confirm` does as well, and takes its place. Without it nothing makes good what Tap never reported, and such a
  record or deletion waits for the account's next write or for ever.
- **Reading** the channel in the indexer's place needs `TAP_URL` and `TAP_ADMIN_PASSWORD` too. Only the
  [K3s staging](../../../deploy/environments/k3s-staging/README.md#who-reads-the-public-records) sets them, and real members
  need a decision first. Both take the same lock, so one of them waits if both run.

- It writes as role `indexer` over a pool of its own, so the login that answers requests still cannot change the index.
  Each copy of the API uses two of that role's sixteen connections, and a third to read.
- Where it reads, the health answer gains what the indexer process has in its own: `indexReader` (1 for the copy that reads), `indexSilentS`, for how many seconds Tap has not
  answered it, `indexFailing`, how many events could not be stored, `indexWaiting`, how many Tap still holds, and `indexBehindS`, for how many seconds those have not become fewer (`libs/tap/index-backlog.ts`). None makes the API unready: it serves what the
  index has.
- A job, `index-compare`, compares the index with members' PDSes (`libs/tap/index-comparison.ts`), as Tap never reports
  some deletes and cannot know what it lost while it was away. Everyone is compared at start and daily at
  05:00 UTC, and where the API reads, also after each time Tap's channel opened, however short it was away: Tap restarted
  before it saved its first cursor never sends what was written meanwhile. Such a pass begins at once, but no sooner than 15 minutes after the last
  pass ended, nor sooner than that one took, so these fill no more than half the time. One that has to wait is noted
  in `appview.comparison_pass` and not forgotten, and any number of openings give one pass. So a deletion Tap lost when it went away a second time
  can stay visible for that wait and the pass itself. `index.pass_done` says how long a pass took (`ms`) and how many
  records were put right meanwhile (`count`). A pass ends once its last account was read; one whose server was still
  busy with another account, or that another copy of the API was reading, can come after that.
- What a pass costs: of a member at least 11 requests to the PDS (two for the revision, one for each of the nine public types, and
  one more for each further 100 records) and three lookups of the DID that no cache answers, at plc.directory for a
  `did:plc`. That is 11,000 requests and 3,000 lookups for 1,000 members, and 110,000 and 30,000 for 10,000. Estimated, not
  measured: about 3 minutes for 1,000 and 27 minutes for 10,000, with two accounts at a time, 21 ms for the requests of
  a small account at a PDS nearby and 100 ms for each lookup.
- The job goes on between passes. Every ten seconds it
  takes 20 of the accounts due in `appview.comparison_due`, whichever process reads. One whose PDS does not answer is due again
  after a minute, then after twice as long each time, up to six hours. It removes and corrects rows no
  newer than what it read, and adds none. When the PDS has a record the index should have, Tap is told to read that repo
  from the start (`index.records_missing`), by way of `appview.left_repo`. Of a member of ours every public type is looked
  for, of anyone else those the index has something of. Accounts it has nothing of are not looked at. A PDS that does not answer, or a repo written to three times while it is read,
  leaves the rows until the next time (`index.compare_failed`), but for records that wait to be confirmed, which are then
  asked for as `index-confirm` does. So does an account whose PDS cannot be found, or is
  another one when that is asked again after the reading. A list counts only when it ended without a cursor and named no
  record twice. A PDS whose lists end in another way, with an empty cursor say, is never compared, and each try logs the
  reason `unclear_end`. The job's time limit ends the requests, the search for the PDS and the correction, which takes
  100 rows in each transaction and waits for no connection or lock past it. An entry without its record makes the whole
  answer no answer (`unavailable`). A row that is right moves to the revision it was read at, so a late older write does
  not replace it. A repo can be at an earlier state than what is known of it, by
  the row's revision or the account's last delete: it was put back, or the PDS answers from an old copy. Such a state only takes
  away, however often it is seen. A record it does not have goes, unless it was stored within the hour, and a page that it
  has for fewer people is held to that. Everything else stays as it is, a page that is missing there included, as that would
  read as public.
  One that waits to be confirmed is settled by the same function as in `index-confirm`; with another version there, the
  index takes that one, as its level is known then. Tap is asked for what is missing before anything is removed, as an account without a row is not looked
  at again. A run over everyone that is cut off notes how far it came (`appview.comparison`), and the next goes on there.

### Limits of what is confirmed, and what to watch

- **An account that never rests.** Each record that has to wait makes answers from before it void, so one whose old writes
  keep coming without a pause of a few seconds may never have one confirmed. They stay unseen. Watch the oldest
  `due_at` and the highest `attempts` in `appview.comparison_due`, and how many accounts have unconfirmed records.
- **No expiry.** `appview.deletion` keeps one row for each account that ever deleted something, until the account is
  erased here, also when its host deleted it: without the revision an old write would be shown again. A row in
  `appview.comparison_due` stays for as long as the PDS does not answer. Watch the number of rows in both.
- **The length of a step.** A comparison holds an account for up to 100 rows in one transaction, and its events wait for that
  long. Each statement has a limit, the transaction as a whole has none of its own. Watch `index.store_failed` with
  SQLSTATE 55P03 or 57014, and how long transactions of the role `indexer` last.
- **A repo put back for real.** Its PDS then shows and opens nothing here: what waits stays unseen, and a page stays as closed as
  it was. After the member's next write the comparison takes the repo as it is, and what was closed or deleted here stays
  hidden until its member chooses ([how](domains.md#a-repo-put-back-to-an-earlier-state)). Nobody can end it sooner:
  setting revisions back in the database would make what came back look as if it had been there all along.

- **Work that grows with an account or a backlog.** Choosing 25 of the records that wait goes over all of the account's, and
  choosing who is due over everyone who is. The accounts that wait for their server's turn are kept in memory without a
  limit. An account too large to list costs up to 200 requests for lists at each try, before the 25.
- **The pass over everyone** has no pace but one account of a server at a time, so a server where many members are may refuse
  some of it for asking too often. Those are compared the next day.
- **A page read from the PDS** is held to the latest revision known of the repo, as a card is. Of an account the index
  knows nothing of there is none, so whoever opens such a page takes the level the PDS has, also from an old copy.

## Chat media bucket (`libs/media-bucket`)

The API stores no files. It deletes chat's attachments from Synapse's bucket with a delete-only key
(`libs/media-bucket`, `domains/chat/media.ts`). A feature that stores files adds its own object-store port and S3
adapter, with tests against RustFS (`deploy/services/rustfs`) or the provider chosen by then.

## Housekeeping (`wiring/cleanup.ts`)

The notification sweep, the expired-session sweep, evidence retention, the abandoned sign-up sweep and the sweep of
agents' expired tokens run every hour, and the erasure retry every five minutes. Each is a
[background job](#background-jobs-libsvalkeyjobsts), so one copy of the API at a time does a scheduled pass. Each copy
also makes one pass as it starts, whether or not the queue can be reached. A pass that fails is logged under the sweep's
own `_failed` event and not tried again before the next one is due. Reads enforce each expiry without them.
While the queue Valkey is away no scheduled pass runs, only those at startup.
