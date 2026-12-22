---
title: "How backend's routes are named and answer"
description: "The conventions every backend route follows: paths, methods, bodies, errors, status codes and versioning."
weight: 20
params:
  doc_kind: reference
---

Every route backend serves follows these conventions. A route that breaks one says why in its pull request. The
contract itself is the route schemas in each feature module's `src/modules/<feature>/model.ts`, and
the official Elysia OpenAPI plugin generates `/openapi/json` from them at runtime. `/openapi` displays the
interactive reference on the same internal listener. This page covers what the schemas cannot show: how a route gets its name and its answers.

File paths, the worker's routes and the tie between a session and its PDS grant describe today
([what changes, and when](https://github.com/unset-sh/unset/blob/staging/docs/current-status.md#rules-that-are-changing)).

Status: agreed with Alex on 2026-11-23 (problem+json errors, `/me`, `/users/:did`, the member id and the Better
Auth wrappers below). The routes follow it; nothing checks the naming rules automatically yet.

## Two groups, two contracts

| Group          | Caller                                            | Where                                                     | Contract                                              |
| -------------- | ------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------- |
| Internal       | Unset's web server only, over the private network | no public address                                         | route schemas, served at `/openapi/json`, unversioned |
| Public (later) | other clients, with scoped tokens                 | `api.unset.sh`, routed at the edge to its own route group | its own contract and decision record, not written yet |

The browser never calls backend. A route never moves from internal to public by being exposed. A public route is
a separate route with its own contract, even when it calls the same operation.

Anything that is AT Protocol data, such as records and the operations other AT Protocol services call, uses
Lexicon and XRPC (`/xrpc/<nsid>`) rather than these REST conventions.

## Paths

- **Plural, kebab-case nouns**, lower case: `/users`, `/me/profile`. The verb is the HTTP method, never in the
  path: `PATCH /me/profile`, not `/me/update-profile`.
- **`/me` is the caller.** Everything under `/me` acts on the member the session belongs to. Backend takes the
  DID from the session, never from the path, query or body, so no `/me` route can reach another member's data.
- **Other members are under `/users/:did`**, named by their full DID, colons included
  (`/users/did:plc:abc123/profile`). A colon is allowed in a path segment (RFC 3986 §3.3, `pchar`), so it needs
  no encoding. A handle is never an id, because it can change hands; a route that accepts one resolves it to the
  DID first.
- **One item of a collection is named by its id** (`/users/:did`). A singleton is singular (`/me/profile`,
  `/health`).
- **Nest at most one level** below an item: `/users/:did/profile` is fine. Anything deeper gets its own
  top-level collection, with a query to filter it (`/posts?author=:did`, not `/users/:did/posts/:id/likes`).
- **An action that is not reading or writing a resource** is a verb sub-path under its area, sent with `POST`:
  `/auth/sign-in/atproto`, `/auth/sign-up/atproto`, `/auth/sign-in/atproto/callback`, `/auth/sign-out`. Keep these few.
- **Versions:** internal paths have none. The public API puts its version first (`api.unset.sh/v1/...`).
  AT Protocol operations stay under `/xrpc/<nsid>` and follow AT Protocol's rules, not these.
- No trailing slash, and no file extension except on a rendered file (`/profiles/:did/preview.png`).

## Identifiers

- **Outside backend, a member is their DID.** Every path, body and answer names a member by DID.
- **Inside backend, a member is a UUID**, Better Auth's user id (`generateId: "uuid"`), with the DID in a unique
  column beside it. App tables key on the DID; the inbox tables key on the Better Auth user and session ids. Account
  erasure deletes a member's rows by those keys in one transaction (`libs/postgres/member-rows.ts`). The UUID
  never leaves backend: no route takes or answers it.

## Methods

| Method   | Use                                                  | Body               | Repeating it |
| -------- | ---------------------------------------------------- | ------------------ | ------------ |
| `GET`    | read; never changes anything                         | none               | safe         |
| `PUT`    | replace the whole resource with the body             | the full resource  | same result  |
| `PATCH`  | change only the fields the body names                | those fields       | same result  |
| `POST`   | create an item in a collection, or perform an action | the action's input | may differ   |
| `DELETE` | remove the resource                                  | none               | same result  |

## Bodies

- JSON only (`content-type: application/json`). Field names are camelCase, matching the lexicons (`displayName`).
- Every field has a limit in its schema: a length for strings and a count for arrays. Where a lexicon defines the
  field, its limits apply (graphemes and bytes).
- A field the schema does not name is dropped before the handler runs, not refused (verified with the
  installed Elysia 2 normalization and contract tests). A handler never reads anything the schema does not declare.
- A success answers the resource itself, with no envelope (`{"did": ..., "handle": ...}`). An answer with
  nothing to say is `204` with no body.
- A list answers `{"data": [...], "cursor": "..."}`, with `cursor` present only when there is a next page, and
  takes `?limit=` and `?cursor=` (the same shape as XRPC lists).

## Errors

A refusal answers an RFC 9457 problem document (`content-type: application/problem+json`,
<https://www.rfc-editor.org/rfc/rfc9457>), the same shape on every route, from one shared schema and one error
mapper in `src/server/http/`:

```json
{
  "type": "about:blank",
  "title": "Unauthorized",
  "status": 401,
  "code": "no_session"
}
```

- `type` is `about:blank` and `title` is the status's standard phrase (RFC 9457 §4.2.1), so neither says
  anything `code` and `status` do not.
- `code` is the extension member web branches on: one snake_case word. Each route's schema lists the exact
  codes it can answer for each status, so web can handle every case, and an unknown code is a contract break.
- A code names what happened from the caller's side (`handle_unverified`, `no_session`). There is no `detail`
  and no internal information: no message text, stack, SQL state, upstream answer, identifier or echoed input.
- **`field`** is the one other extension member. A refusal of one field of the body names it (`"field":
"description"`), so web can show the message beside that field. It is the field's name from the schema, never
  what was in it, and each route's schema lists the fields it can name. Alex agreed to it on 2026-11-25.
- A body that does not parse (`400` `invalid_request`), request schema failures (`422` `invalid_request`) and
  unexpected errors (`500` `failed`) go through the same mapper. Elysia 2.0.0-rc.10 does not read a body on GET
  or HEAD. Other methods in this API do, including a route that declares no body schema. A response that fails
  its own schema is a server failure: `500` `failed`. The log line names the route template and the word
  `response`, and does not include the invalid value or the validator's message.

| Status | Meaning here                                                       | Example codes                                      |
| ------ | ------------------------------------------------------------------ | -------------------------------------------------- |
| `400`  | the body did not parse, or the input was well formed but refused   | `invalid_request`, `handle_unverified`, `expired`  |
| `401`  | no valid session                                                   | `no_session`                                       |
| `403`  | the request may not do this                                        | `untrusted_origin` (a cookie without web's Origin) |
| `404`  | no such resource                                                   | `not_found`                                        |
| `409`  | the resource changed since it was read                             | `conflict`                                         |
| `413`  | the body is larger than the listener allows                        | `payload_too_large`                                |
| `422`  | the request does not match its schema                              | `invalid_request`                                  |
| `500`  | backend failed, including a response that breaks its schema        | `failed`                                           |
| `502`  | an upstream service answered, but wrongly                          | `failed`                                           |
| `503`  | a dependency could not be reached in time, or backend is not ready | `pds_unreachable`, `identity_unavailable`          |

## Authentication

- Web sends the member's session token as `Authorization: Bearer <token>`. Routes that need a session say so in
  their schema and answer `401` with code `no_session` without one.
- The token is signed: Better Auth's token, a dot, and its HMAC under backend's secret, the form Better Auth's own
  session cookie carries. Backend accepts no unsigned token, so the token stored in `auth.session` is not a credential
  without the secret.
- Web treats the token as opaque. Unset's transport contract permits 1–1024 ASCII characters using
  [RFC 6750 §2.1's bearer grammar](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1): letters, digits,
  `- . _ ~ + /`, followed only by optional `=` padding. The 1024-character limit is ours, not a vendor guarantee.
  It leaves room for the cookie name and attributes even if each value character takes three bytes to encode;
  web tests the complete serialized cookie against a conservative 4096-byte budget
  ([RFC 6265 §6.1](https://www.rfc-editor.org/rfc/rfc6265.html#section-6.1)). Transport validity does not prove
  authenticity: the API still verifies the signature and live session.
- A session ends seven days after its last renewal; a use at least a day after the last renewal renews it.
  It also ends when its AT Protocol grant can no longer be refreshed: unset keeps no lifetime of its own beyond the
  PDS's. The hourly session sweep refreshes, through the member's PDS, up to 50 grants a run whose token set was
  last stored more than a day ago and that still carry a live session; a refused refresh deletes the grant, and its
  sessions go with it. Each refresh waits at most five seconds and a run's refreshes stop after 20; a PDS that does not
  answer is left out of the following runs for a day, so unreachable servers never take the places of reachable ones.
  That wait is kept in each API replica's memory. While a PDS cannot be reached its grant cannot be refreshed or found
  revoked, so a revocation is seen at most about a day after the PDS answers again.
  The callback returns `{sessionToken, expiresAt}` using the created session's expiry. `/me/session` returns
  `{did, expiresAt, email}` after reading the current session. Both expiry values are UTC ISO date-times with four-digit
  years in `Date.toISOString()` form. Web uses this expiry for its initial cookie and subsequent renewal, without
  its own lifetime default or cap.
- A request that carries a cookie must come from web's origin, or it is refused with `403` and code `untrusted_origin`,
  before any route runs.
- Better Auth's own routes are not mounted. Backend's routes call Better Auth from inside (see below).

Deploy the expanded callback response to every API replica before deploying web that requires `expiresAt`.
Earlier web versions ignore the added field. New web treats missing, malformed or elapsed expiry as an unavailable
backend and keeps an existing session untouched; it never falls back to a fixed lifetime. Roll back web first if
removing the API field. Existing tokens remain valid; this change needs no database migration or forced sign-out.

## Routes that wrap Better Auth

Better Auth's own HTTP routes are not mounted, so web cannot reach them. Every route web calls is backend's own,
with route schemas documented at `/openapi/json`, and calls Better Auth inside through `auth.api.*`. The wrapper
exists so that:

- the contract web codes against is ours, and does not change when Better Auth's routes do;
- errors come back in this page's problem shape, with no Better Auth message text;
- a session is valid only while the member's AT Protocol token set is, which Better Auth alone does not know.

Better Auth keeps the hard parts: the session token's format and signature, its lifetime, and the origin and CSRF
checks. The AT Protocol sign-in is a Better Auth plugin (`src/libs/auth/atproto-plugin.ts`), called through
`auth.api.*` like the rest; no route calls Better Auth over HTTP.

The session carries the member's DID as a Better Auth `additionalFields` field. The handle is never stored with it:
a handle can change or pass to someone else, so a route that shows one checks it against the DID document each time
(`src/domains/identity/verify-handle.ts`, cached briefly) and leaves it out when it does not resolve back.

Each wrapping route's OpenAPI description names the Better Auth call it makes and why it wraps it. They are:

| Route                                  | Better Auth call                                           | What the wrapper adds                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/sign-in/atproto`           | `auth.api.atprotoSignIn` (our server-only plugin endpoint) | handle checks, the PDS authorization URL                                                                                                                                                                                                                                                                                                        |
| `POST /auth/sign-up/atproto`           | `auth.api.atprotoSignUp`                                   | the sign-up server's account creation URL (prompt=create); the callback is sign-in's                                                                                                                                                                                                                                                            |
| `POST /auth/sign-in/atproto/callback`  | `auth.api.atprotoCallback`                                 | the OAuth callback; finds or creates the member, starts the session                                                                                                                                                                                                                                                                             |
| `POST /auth/sign-out`                  | `auth.api.atprotoSignOut`                                  | ends this browser's session; revokes the PDS grant with the account's last one                                                                                                                                                                                                                                                                  |
| `GET /me/session`                      | `auth.api.getSession`                                      | a cheap signed-in check that answers the DID, current expiry and whether the member's PDS says their email is confirmed                                                                                                                                                                                                                         |
| `POST /me/email/check`                 | `internalAdapter.updateUser`                               | asks the member's PDS now whether their email is confirmed and caches only that answer, never the address                                                                                                                                                                                                                                       |
| `PUT /me/legal`                        | `internalAdapter.updateUser`                               | keeps the versions of the terms and privacy notice the member agreed to, with the time, on their user                                                                                                                                                                                                                                           |
| `GET /me/profile`, `PATCH /me/profile` | `auth.api.getSession`                                      | the caller's DID; the profile itself is their PDS record                                                                                                                                                                                                                                                                                        |
| `GET /me/page`, `PATCH /me/page`       | `auth.api.getSession`                                      | the caller's DID; the level is on their main page, recorded with the authorizer                                                                                                                                                                                                                                                                 |
| `GET /me/passkeys`                     | `auth.api.listPasskeys` (passkey plugin)                   | no public key or credential id; the authenticator's maker when known                                                                                                                                                                                                                                                                            |
| `POST /me/passkey-registrations`       | `auth.api.generatePasskeyRegistrationOptions`              | the challenge cookie handed to web as `ceremony`; the account labelled by handle                                                                                                                                                                                                                                                                |
| `POST /me/passkeys`                    | `auth.api.verifyPasskeyRegistration`                       | `ceremony` sent back as the plugin's cookie                                                                                                                                                                                                                                                                                                     |
| `PATCH`, `DELETE /me/passkeys/:id`     | `auth.api.updatePasskey`, `auth.api.deletePasskey`         | another member's passkey is `not_found`, as one that does not exist                                                                                                                                                                                                                                                                             |
| `GET /me/sessions`                     | `auth.api.listSessions`                                    | no tokens; marks the caller's own browser                                                                                                                                                                                                                                                                                                       |
| `DELETE /me/sessions/:id`              | `auth.api.revokeSession`                                   | names a session by id from the caller's own list; refuses the caller's own                                                                                                                                                                                                                                                                      |
| `DELETE /me/account`                   | `auth.api.deleteUser`                                      | erases what unset.sh keeps first (`beforeDelete`): chat account, inbox rows, the AT Protocol grant, the authorization facts                                                                                                                                                                                                                     |
| `GET /me/notifications`                | yes                                                        | `{data: [{id, reason, topic, sentAt, seen}], count, cursor?}`, newest first, at most `limit` (1 to 50, default 50); `count` is the unseen read, capped at 10; `cursor` only when older entries exist, sent back as `?cursor=` for the next page (`count` then describes that page). A sign-in alert is not listed to the browser that signed in |
| `POST /me/notifications/seen`          | yes                                                        | 204, marking this browser seen up to `{upTo}`; an id this browser may not see marks nothing; 422 `invalid_request` for an id that is not a UUID                                                                                                                                                                                                 |
| `POST /me/notifications/dismissals`    | yes                                                        | 204, deleting `{ids}` (1 to 50), or every visible entry sent no later than `{upTo}`; an id that is gone, another member's or hidden from this browser deletes nothing                                                                                                                                                                           |

## The internal routes

| Method and path                       | Session | Answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                         | no      | `{status}`; 503 when not ready                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /users/:actor/profile`           | no      | `{did, handle, displayName?, description?, cards}`. `:actor` is a DID or handle, resolved by the AT Protocol identity libraries. `handle` includes `handle.invalid`. `cards` lists the main page's cards in order, each by `kind` (`text`, `pictures`, `links`, `contact`, `code`, `projects`, `skills`, `article`) with its `layout?` and `surface?`; an unknown kind, an empty card and a non-http(s) link are left out. A caller the page's visibility keeps out gets no cards and `restricted`. `unpublished` marks a page that is private for now: no page saved yet, or one kept for its member alone; others get `restricted` with it, and it is never indexable. A signed-in caller also gets the private cards in the member's personal space the authorizer lets them see. `search: {indexable, title?, description?}`: indexable only for a public page whose member let search engines list it, and the member's search title and description once they opted into either listing; a failed read of the choices is not indexable. Unknown and missing are both `not_found`. |
| `POST /auth/sign-in/atproto`          | no      | `{url}` for `{handle, nonce}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /auth/sign-up/atproto`          | no      | `{url}` for `{nonce}`: SIGN_UP_SERVER's account creation page; `sign_up_closed` without one. The callback takes the account the server created                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /auth/sign-in/atproto/callback` | no      | `{sessionToken, expiresAt}` for `{query, nonce}`; `state_mismatch` when the nonce is not the start's, `account_mismatch` when the server signed in another account than the handle named, `scope_missing` when the grant lacks a required scope. A mismatch or a missing scope leaves the account's other sessions and ends the grant only when none remain                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /auth/sign-out`                 | yes     | 204                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /me/session`                     | yes     | `{did, expiresAt, email, legal}`; `legal` is the `{terms, privacy}` versions agreed to, or null; `email` is `confirmed`, `unconfirmed` or `unknown` (the PDS has not said); 401 when the PDS shows the grant was revoked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /me/email/check`                | yes     | `{email}` from the member's PDS now; 503 `pds_unreachable` when it does not answer in time, and the cached answer stays                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PUT /me/legal`                       | yes     | 204 for `{terms, privacy}`, each a `YYYY-MM-DD` version; recorded with the time                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /me/profile`                     | yes     | `{did, handle?, displayName?, description?}`; `handle` only when it verifies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `PATCH /me/profile`                   | yes     | the updated profile, for `{displayName?, description?}` (at least one); 400 names the refused `field`; 409 when the record changed meanwhile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /me/page`                        | yes     | `{visibility, chosen?}`: who sees the member's profile, from their main page (`sh.unset.actor.page/self`): `public` when there is no page or no level, `owner-only` for a level this version does not know; `chosen` says whether they ever chose. Enforced by Unset: `GET /users/:actor/profile` answers the cards only to callers the level allows, holding the page to the stricter of the record and the authorizer's copy. The record stays public on the network, so for other apps the level is a request                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `PATCH /me/page`                      | yes     | `{visibility, unmoved?}` for `{visibility}`; cards move to match the new level, and `unmoved` counts those the PDS did not take yet, which the graph worker moves later; 409 when the page changed meanwhile; 503 `authorization_unavailable` means try again: a narrowing is recorded with the authorizer before the page is written and a widening after, so a failure never shows the profile to more people than chosen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /me/discoverability`             | yes     | `{searchEngines, aiSearch, title?, description?}`: the member's Search and AI choices, both off until turned on; app data in Postgres (`app.discoverability`), never a PDS record. Authorizer: `update` on the caller's profile                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `PUT /me/discoverability`             | yes     | the saved choices, for the full resource; texts trimmed, title at most 70 code points and description 200, one line (400 `text_too_long` or `text_invalid` with `field`); all off deletes them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /discoverable-profiles`          | no      | `{data: [{did, handle?}]}` for `?for=search-engines` or `?for=ai-search`: members whose main page is public in their own repo (read there as a signed-out visitor) and open to a visitor and who turned that listing on, in DID order, capped at 50,000 and 10,000 with no cursor; `handle` only when it verifies, and a member whose repo, handle or permission cannot be read now is left out                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /me/passkeys`                    | yes     | `{data: [{id, name?, provider?, synced, createdAt}]}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /me/passkey-registrations`      | yes     | 201 `{options, ceremony}`: `options` for the browser's `navigator.credentials.create`; 403 `sign_in_again` when the session started more than a day ago                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /me/passkeys`                   | yes     | 201 the new passkey, for `{ceremony, response, name?}`; 400 `ceremony_expired` or `passkey_refused`; 403 `sign_in_again`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `PATCH /me/passkeys/:id`              | yes     | the renamed passkey, for `{name}`; 404 when it is not the caller's; 403 `sign_in_again` when the session started more than a day ago, `passkey_required` without a passkey assertion in the last five minutes (a code does not count)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `DELETE /me/passkeys/:id`             | yes     | 204; 404 when it is not the caller's; 403 `sign_in_again` when the session started more than a day ago                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /me/sessions`                    | yes     | `{data: [{id, current, userAgent?, createdAt, lastActiveAt}]}`, newest first; 403 `sign_in_again` when the session started more than a day ago                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DELETE /me/sessions/:id`             | yes     | 204, signing that browser out; 409 `current_session` for the caller's own (sign out instead); 404 when it is not the caller's; 403 `sign_in_again`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `DELETE /me/account`                  | yes     | 204, the account deleted and every browser signed out; 403 `sign_in_again` when the session started more than a day ago; 503 `failed` when a step did not finish, which is safe to try again (after signing in again if the session ended). The AT Protocol account stays on the sign-in server                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

## Changing a route

The internal contract has one caller, so it is not versioned. Change it in an order that keeps the running pair
working: add the new field or route in backend, move web to it, then remove the old one in a later release
(expand, then contract). Live OpenAPI documentation follows the running routes; no YAML snapshot is committed.
`bun run generate` empties `dist/` and has `tsc` write the routes' type there, before the type checks and tests that
import it; nothing in `dist/` is committed. tsc also writes a declaration for every file it read on the way. The package
exports only `dist/scripts/app-type.d.ts`, which imports nothing: web puts the routes in its own `Elysia` type
(`ServerApp` in `apps/web/src/lib/server/backend/client.ts`), so the two apps need not share one installed copy. CI tests the generated OpenAPI document's route coverage, schemas and response content types.

Alex approved runtime OpenAPI documentation on 2026-11-27, superseding the YAML requirement in the pinned
org-0015/org-0017 records
([org-0024](https://github.com/unset-sh/agent-kit/blob/main/skills/org-decisions/records/org-0024-runtime-openapi-documentation.md)).
Keep the live contract tests. Web imports only `@unset-sh/api/app`, the package's sole type-only export, and never loads
server code. OpenAPI and Scalar work protects the internal listener and authentication data: preserve the pinned Scalar
bundle, review hosted, CDN and proxy access separately, and do not add a second hand-maintained specification.

The document's error responses are relabelled after the plugin builds them. `@elysia/openapi` 2.0.0-rc.1 labels
every object response `application/json`, and its generated responses override `detail.responses`, so a route can't
say that its error body is `application/problem+json`. `apiDocumentation()` (`src/server/http/openapi.ts`) hooks
`onAfterHandle` on `/openapi/json` and moves each response whose schema has `type` and `code` to that media type. It
changes the documentation only; the route schemas and the HTTP responses stay authoritative. Remove it once
the plugin lets a route set a response's content type
([elysiajs/elysia-openapi#55](https://github.com/elysiajs/elysia-openapi/issues/55)), and check the issue at each
plugin upgrade.

Elysia v2 is approved. Use the exact Elysia, Eden and OpenAPI versions in the manifests. Route options precede the
handler in three-argument calls. Verify hook scope, class-based error mapping and schema composition against the
installed release. Each route group accepts its ports and returns one specific `new Elysia({ name })` chain, because
generic factories widen Eden types. `src/server/http/internal-api.ts` mounts the groups.

Logs never carry a DID, handle, email, address or token, so a route's log line names its outcome only.

Each response's `http.request` line adds up the request's outside calls in `steps`: time and count for PDS calls
(`pds`, `pds-n`), the OAuth lock (`oauth-lock`), token-set reads (`token-read`), the OAuth client's fetches
(`pds-fetch`) and space reads (`space-fetch`). Calls side by side each count in full, so a total can pass `ms`.

## What each module asks the authorizer

A module's routes act on the caller's own resources, so most ask the authorizer about the caller's own account or
profile; the rest need only a session or are public by design.

- **Agents:** the OAuth authorization server's public paths and the MCP endpoint need no session, because an agent
  has none; the server checks its own tokens and signatures, and the MCP endpoint answers only a verified access
  token. Allowing an agent changes what it may read of the member's data, so describing and answering a request need
  `manage_security` on the caller's own account.
- **Chat:** any member with chat can be sent a request, whatever their page privacy and whether they blocked the
  caller. A blocked person's request stays pending, as Synapse's ignore keeps it, so they are never told. The contact
  lookup answers one 404 for every way it can fail, so it never tells a stranger from a member without chat. The door
  on unset.cc asks the same two questions (a contact, and a partner's public name) with a signed envelope naming the
  member its browser signed in as, and gets the same read and the same 404 as that member. The door also has the API
  end one chat device when its browser logs out, because only the API's ticket can sign in on the homeserver to end it.
- **Confirmation:** an authenticator app or email code counts five minutes for the session, exactly as a passkey
  assertion does (`POST /me/passkey-assertions`), for every action that asks for one (`passkey_required`): chat
  tickets, passkey and method changes, deleting the account. Each route asks the authorizer first;
  `src/libs/auth/confirmations.ts` does the rest through Better Auth. Codes go only to one plain address
  (`MAIL_ADDRESS`, `modules/confirmation/contracts.ts`; the mailer checks it again), and one inbox gets five a day for
  each feature, however the address is spelled and whichever account asks (`codeMailKey`, `libs/auth/better-auth.ts`).
- **Discoverability:** the choices are the caller's own settings, so both routes ask for `update` on the caller's
  profile; reading them is no wider than changing them. The listing names only pages that are public and whose members
  opted in, which robots.txt and the sitemap publish anyway, so it is public to call. A page is listed
  when the member's own repo says it is public and `domains/authz/public-page.ts` lets a visitor read it.
- **Images:** adding a picture to one's own page is changing one's profile, so the upload asks the authorizer about
  the profile. Both reads fetch only for an account unset.sh knows (`MembersPort.known`), so no one can make the API
  fetch from any DID's PDS.
- **Plugins:** installing and removing change what a plugin may read, so they need `manage_security`; installing or
  granting more also needs a fresh confirmation (`PasskeysPort.gate`), so a stolen session alone cannot grant a plugin
  anything. `install` in `domains/plugins` decides what counts as more under the install lock, from the installation as
  it is by then. Using an installed plugin needs a session, and the broker decides again every operation the plugin calls.
- **Search:** a session is all either search needs. Web search reads nothing of anyone's, and people search shows only
  profile basics, which are public on the network, so there is no resource to ask about. A query is never logged; web
  search's leaves the stack only through the provider, and people search's never leaves it.
- **Session:** each route wraps a Better Auth server call, so web codes against this contract and error shape, never
  Better Auth's own routes, which are not mounted.
