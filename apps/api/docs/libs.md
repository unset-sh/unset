---
title: "How the API's libs talk to the outside"
description: "What src/libs holds, how shared clients are registered as named Elysia plugins, and design notes for the egress guard, the sign-in lock, community founding, the chat homeserver client and the work-queue rule."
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

## Shared clients as named Elysia plugins

Each client that modules share gets one plugin in `libs/<system>/plugin.ts`. A plugin decorates the client onto
the app under a fixed name, so every request handler reads it from its context. The client itself is built from the
configuration in `libs/<system>/create.ts`, which `main.ts` calls. A module may import a lib's plugin, never its
`create.ts` or config (`modules-through-ports`), and a plugin never reads the configuration
(`plugins-take-built-clients`):

| Plugin     | Decorates                                                          |
| ---------- | ------------------------------------------------------------------ |
| `postgres` | `db`: whether the main pool answers (`ready`)                      |
| `auth`     | `authDatabase`: whether Better Auth's connection answers (`ready`) |
| `openfga`  | `openfga`: the authorizer, the fact writer and plugin projection   |
| `valkey`   | `valkey`: whether the queue answers (`ready`)                      |

Elysia shares a plugin's decorators with every route of the app that uses it, not only the module that asked. So a
decorator holds ready-made operations only, never a secret or an object that holds one: the Postgres pools and the
Valkey options carry passwords, so their plugins expose only `ready`, and the pools stay with the composition root.
Each plugin has a test that a route sees nothing more.

`libs/index.ts` builds the record of plugins from the clients (`libsOf`); `main.ts` builds the real clients from the
configuration. No code registers them app-wide: a module `.use()`s the ones it reads, and its sibling routes still see
them, which is why a plugin exposes no secret. The `openfga` plugin is seeded with the OpenFGA URL, store and model, so
an app that holds two models (a test against a second one) keeps both. The others are singletons: registering a plugin
again under the same name does not build a second client. Other shared clients (the mailer, the image worker, the AT
Protocol runtime) get a plugin with the first module that reads them; until then `src/wiring/` passes them in.

A module `.use()`s the plugins it reads, so its dependencies show in its own file. `modules/health` does this:
`index.ts` uses `db`, `authDatabase`, `openfga` and `valkey`, and `service.ts` decides readiness from them.

Tests build the app through the same plugins. `testApp(fakes, deps)` in `server/http/test-deps/app.ts` registers fakes
from `libs/testing` and the test calls `app.handle(new Request(...))`, as Elysia's
[unit test guide](https://elysiajs.com/patterns/unit-test) shows. A client the test does not give is a stand-in that
throws when called, naming the member, so a test lists only what it reaches.

## Egress guard (`libs/egress`)

Every outbound request that a caller can influence names a policy. The guard resolves the host once, vets every
answer against the policy (public or private addresses, never a reserved range), and connects to the vetted address
itself. A check followed by a second resolution would lose to DNS rebinding, so the name is never resolved again.

On Bun the connection is `fetch` to the vetted address, with the original name kept for `Host`, SNI and the
certificate check. An undici `Agent` with a pinned lookup is not used: Bun replaces undici with a shim whose connect
hooks do nothing, so a guard built on them would stop guarding without any error.

Redirects are followed only when a GET asks for them, and each hop is vetted again as a new request. Time, raw bytes
and decompressed bytes are all capped. Idempotent requests give each address but the last a short window to answer
before trying the next; a POST keeps its whole deadline on one address, since a timeout does not prove the request was
not applied.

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
once, and its lock stays held until its work ends rather than lapsing with the lock's usual idle timeout.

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

## Work queues and events between services

Work passes between services through three queues: `appview.page_change` (indexer and API to graph worker),
`app.graph_due` (API to graph worker) and the `plugin-events` Valkey stream (API to plugin worker). There is no outbox
or event bus. Each follows the same rule, and a new queue follows it too:

- Delivery is at least once. A consumer can see the same work twice, after a crash, a deploy or a slow run.
- Each consumer is idempotent by its key: the DID for `page_change` and `graph_due`, the dedupe key for plugin events
  (`plugin-event:<key>`, set by the publish script), and the record's `rev` for the indexer (`apps/indexer/src/store.ts`).
- A consumer claims work with a lease and deletes it only once the work is done. `page_change` pushes `due_at` out by
  the lease and deletes only while that lease still holds, so a crash leaves the row to come back, and a change queued
  again during the run is not lost. The plugin stream's pending entries play the same part: an unfinished delivery is
  claimed again once idle.
- A `page_change` run syncs the page's level with the authorizer, then moves each card its level puts in the other
  store under the page's own lease (`domains/page/page-lease.ts`), reading public pictures through the same Ozone check as
  the API (`wiring/picture-check.ts`) (`server/jobs/page-sync.ts` `syncPage`); a card that stays where it was keeps the change
  queued and backing off. `PATCH /me/page` and sign-in queue the page themselves when a card stayed, so a move the PDS
  refused is tried again even when the indexer saw no change.
- Every drop is logged with an event code and counts, never a member id: `page.sync_dropped`, `plugin.event_dropped`,
  `plugin.event_unreadable` and `plugin.event_gone`. A raise that fails is logged as `plugin.event_raise_failed`; the
  member's own action has already succeeded.
- A capped queue warns before it trims: the plugin stream keeps about 10 000 entries and logs `plugin.events_near_cap`
  at 80%, at most once a minute per process.
- A daily sweep queues every signed-in member again for `page_change` and `graph_due`, so anything lost outside these
  rules is repaired within a day.

## Chat media bucket (`libs/media-bucket`)

The API stores no files. It deletes chat's attachments from Synapse's bucket with a delete-only key
(`libs/media-bucket`, `domains/chat/media.ts`). A feature that stores files adds its own object-store port and S3
adapter, with tests against RustFS (`deploy/services/rustfs`) or the provider chosen by then.

## Startup and hourly housekeeping (`server/jobs/cleanup.ts`)

Expired OAuth state, the notification sweep, the expired-session sweep, evidence retention, the erasure retry and the
abandoned sign-up sweep run at API startup and hourly. They are the accepted narrow housekeeping exceptions to the
worker boundary, and reads enforce each expiry without them. Other independent background work keeps the worker
boundary, idempotency and partial-failure recovery.
