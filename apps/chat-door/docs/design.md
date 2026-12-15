# chat-door design notes

How the door's modules fit together. [AGENTS.md](../AGENTS.md) holds the working rules; the source comments hold
only short per-file notes.

## Sign-in and Log out (`src/domain/browser.ts`)

Redeem checks, in order: the ticket's signature, audience and time (the API's key), that this browser holds the hop's
one-time value the ticket names, and that its jti is new, which the door records before anything else happens. The
homeserver then signs this browser's device in for the member the ticket names: the door forwards the ticket itself
inside its own envelope, and Synapse's ticket login (`apps/chat-server-policy`) checks both and burns the ticket again,
so the door cannot name the member. The device is the same one when the browser already holds one for the member, so
its keys and the browser's store still open after a session ended; otherwise the door draws a new device and lock key.

Log out has the API end the device first (only the API's ticket can sign in to end it) and forgets the row, its lock
key with it, only then, so a failure leaves the row for another try. The door holds a token only within the call that
minted it.

A ticket whose gate is `door` also needs an assertion of one of the member's unset.cc chat passkeys before its jti is
burnt. That assertion is then the sign-in's gate, in place of the unset.sh step-up the API skipped. Every sign-in draws
the challenge the browser may add a passkey with.

## Chat passkeys (`src/domain/passkey.ts`)

Each is the door's own WebAuthn credential (rpId is this origin's host, never unset.sh's), kept with the member's
recovery key wrapped by the browser under that passkey's PRF output.

- At sign-in, a `door`-gated ticket (the API checked only the unset.sh session, because the member has a chat passkey)
  is redeemed only after an assertion of one of the member's passkeys verifies. Its challenge derives from the ticket's
  jti, which the redeem burns, so an assertion opens one ticket once.
- That assertion also releases the passkey's wrapped key. The door never sees the PRF output, which stays in the page,
  so neither the door nor its database can open the key.
- Adding a passkey needs the challenge the browser's sign-in drew (15 minutes), so it follows a fresh gate. The API is
  told the member has one only after it is kept, and told they have none before the last one goes, so a failure between
  the two leaves the unset.sh step-up in force.

Verification is `@simplewebauthn/server` with user verification required. The member's unset.sh passkey unlocks too: the
page asks for it on unset.cc through Related Origin Requests, with a salt the door keeps from unset.sh. Its key and
counter stay with the API, which verifies each of its assertions (`checkWeb`); the door keeps only its wrapped key. The
trade-off is that the door's database together with a script on unset.sh could open that key, as neither alone can.

A new recovery key retires the member's passkeys rather than deleting them (Alex, 2026-12-12). Each one with a wrapped
key moves to `door.retired_passkey` in one statement: it no longer signs in, but "Use an older passkey" can still open
the old key it wrapped, and with it the messages that key locked. `POST /passkeys/retired` draws a five-minute challenge
for them, kept apart from the registration challenge so drawing it never counts as a fresh sign-in, and lists them with
the member's salt when one is an unset.sh passkey. `POST /passkeys/retired/open` takes that challenge once and, for an
assertion the door (its own passkey) or the API (an unset.sh one) verifies, gives back every old wrapped key of that
passkey, one per reset it was kept through. The door still cannot open them. Retired copies go with the member's
message history (`forget_retired` on the count listener, which the API sends when it deletes that history), with that
passkey from Security settings, and at erasure.

## Setup claim (`src/domain/setup.ts`)

At most one browser at a time runs an account's "Save your recovery key" setup, so two browsers never each make a
signing identity and a vault. A browser claims only through the device it holds. A claim lasts two minutes, which the
open setup page renews every 30 s and gives back when it goes (`pagehide`); a holder that never comes back blocks
others only until then. Another browser may take the claim over ("Set up here instead"): the key the first one shows
was never written, and it claims again before the vault, which then refuses.

A release with `saved` follows a written vault, so the door then tells the API the member's key is saved; a setup the
page finds stopped half-way where no browser can finish it is told as `needs_attention` (API `POST /chat-door/setup`).
Either word only changes what unset.sh reminds the member of, so a failure to tell is not the page's problem.

## Count listener and push (`src/count.ts`, `src/domain/push.ts`)

The count listener is on the internal network only. Synapse's pusher posts the member's number to the push gateway
path, and the API reads it back by DID with `count`, signed with its ticket key (kid `api`, audience `chat-door`,
exactly `cmd` and `did`), as `end_sessions` is. Synapse may push only to this listener's address
(`ip_range_whitelist`), so it listens on that one address. The API also posts `end_sessions` (`POST /sessions/end`) when
an unset.sh session ends, and `erase` (`POST /accounts/erase`, exactly `cmd` and `localpart`) when a member's account is
deleted; the door then deletes every row it keeps for them, and the API deactivates their Matrix account. Log lines
carry the route template, method and status only.

The chat page registers a pusher with a key the door gave its browser row, so Synapse tells the door the member's number
and nothing else (`include_content: false`). A browser gets a key only through the device it holds, a new key replaces
its last one, and only the key's sha256 is kept. A notification for a key the door does not hold is rejected, which
makes Synapse drop that pusher (Matrix push gateway API, `rejected`). The notification arrives as
`{ notification: { counts: { unread }, devices: [{ app_id, pushkey, ... }], ... } }` with format `event_id_only`.

## Page and CSP (`src/page.ts`, `src/routes.ts`)

The door serves apps/chat's Vite build, read once at start. The document is at `/` and gets `WEB_ORIGIN`; every built
file is at `/assets/<name>`, content-hashed, so cached for good. Only the kinds the page ships are served, each with its
one type; any other file in the build stops the start. Outside production a missing build serves a placeholder; in
production it stops the start. Every answer carries the security headers and no-store, except the content-hashed
files. Every POST must come from the door's own origin. A refusal is `{ code }` with a fixed word and carries no ticket,
token, key, DID or chat id.

## Internal callers (`src/upstream.ts`)

Two callers, each signing with the door's Ed25519 key (kid `door`): Synapse's ticket login (`org.unset.door`, the
browser's ticket inside the door's envelope), `/logout` and a reset's vault check on its client listener; and the API's
lookups and device ends for the member a browser signed in as (`/chat-door/contacts`, `names`, `devices/end`,
`passkeys`, `setup`, `blocks`, `reports`, `space-copies`). Both are fixed, configured origins on internal networks, the
API's over mutual TLS outside dev and test, each call capped at 5 s. No token, localpart or DID is logged.

## Limits (`src/domain/limit.ts`)

Per-browser limits count in memory. Web's limiter (`apps/web` http/limits) keeps its shared buckets in Valkey, which the
door does not have.

## Ticket, gates and envelopes (moved from AGENTS.md)

A ticket is the API's (kid `api`, audience `chat-door`). The door checks it, compares its `state` with the one-time
value cookie, and records its jti before anything acts. It then forwards that same ticket to Synapse's `/login`
(`org.unset.door`, `session: "login"`, which keeps a door envelope out of every UIA) inside its own envelope (kid `door`,
audience `chat-server`, exactly `ticket`), with the device id it chose. Synapse checks both, burns the ticket again and
takes the member from it. The door also signs the `contact`, `name` and `end_device` asks for the API, naming the row's
member and the ticket's `sessionRef`, which the API checks is one of that member's live unset.sh sessions for the
lookups.

A ticket's `gate` says what the API checked. `passkey` is the unset.sh step-up. `door` is only the session, for a member
with an unset.cc chat passkey: the redeem then needs an assertion of one of their passkeys (`src/domain/passkey.ts`,
challenge bound to the ticket's jti, `@simplewebauthn/server`) before the jti is burnt, and releases that passkey's
wrapped recovery key, which only its PRF output in the page opens.

Passkey routes:

- A sign-in draws the 15-minute challenge `POST /passkeys` adds one with. `/passkeys/forget` needs it live too and does
  not take it. The API hears `passkeys yes` after one is kept and `no` before a forget.
- The member's unset.sh passkey unlocks too (rp `web`). The page asks for it through Related Origin Requests with their
  PRF salt (`door.prf_salt`), which `/sign-in/passkeys` gives only to the hop's browser and `/passkeys/salt` gives within
  the challenge. `/passkeys/link` keeps its wrapped key. The API's `verify_passkey` ask checks each of its assertions
  against Better Auth's passkey.
- A new recovery key retires the member's passkeys (`door.retired_passkey`) instead of deleting them. `/passkeys/retired`
  draws its own five-minute challenge for them, and `/passkeys/retired/open` gives a verified one's old wrapped keys back.

## Setup and reset envelopes

- Setup's claim lasts two minutes, renewed every 30 s by the open page, given back by its `pagehide` keepalive fetch,
  and taken over by `takeOver: true`. `/setup/release` with `saved: true` follows a written vault, so the API then hears
  `setup key_saved`. `/setup/interrupted` tells it `needs_attention`. The API adds a chat passkey to a saved key to answer
  `ready`. The door keeps no setup state beyond the claim.
- A redeem's `reset` is a second ticket of the same hop and member, gated `reset` (an unset.sh assertion made for this
  hop), burnt like a sign-in's. It comes back as `resetEnvelope` for "Start setup again"'s cross-signing reset
  (`resetAuth`, Synapse's `org.unset.reset`), only in a tab and only while the account's key backup and default secret
  storage key both answer 404 to the token the redeem just minted.
- A hop's `force-reset` ("Lost your passkey and recovery key?") asks unset.sh for the API's erase-key ticket instead. The
  redeem's `forceReset` brings it back and the door answers `forceResetEnvelope`, its envelope around it, only for the
  member a step-up ticket (gate `passkey`) just signed in, never in the box. The door holds no erase key: Synapse's
  `org.unset.force_reset` checks both.
- `POST /vault/archive` has Synapse's module append the member's current vault to their archive (the door's
  `archive_vault` envelope).

## Devices and pages

- A device id is drawn here (16 of `A-Z0-9`) and never given to another row. A browser's next sign-in for the same member
  reuses it, so its keys and store survive a session's end (`session_lifetime`, 24 hours).
- The page is served at `/`, at `/dm/<did>` (a Message link) and at `/setup` (onboarding's setup tab), with `WEB_ORIGIN`
  written into its `unset-web-origin` meta at start, the one origin the box talks to.
- `/block` and `/report` ask the API to block or report a chat partner as the row's member (`block` and `report`
  envelopes naming the partner's localpart; a report's reason and the text the page decrypted ride beside it).
- `/space-copy/status`, `/space-copy` and `/space-copy/read` carry the member's encrypted key copy between the page and
  the API's `space_copy` envelopes (`op`: status, save, read), which keep it in the member's own atproto space. The file
  is ciphertext only the recovery key opens, at most 5 MiB in base64url. `/space-copy` names its device in the query
  (`?deviceId=`), so its origin, cookie, device row, member limits and declared length are all checked in `onRequest`,
  before its body is read. A refused one is never read. Every other POST body is held to 8 KiB before it is read, and a
  chunked one is refused (411).

## Request limits per route

Every POST that acts for a browser is limited per browser in memory, before its device is looked up:

| Routes                                                                         | Limit                                         |
| ------------------------------------------------------------------------------ | --------------------------------------------- |
| `/chat-id` and `/chat-name`                                                    | 120 a minute together                         |
| `/block` and `/report`                                                         | 10 together, then 20 per member over browsers |
| `/sign-in/redeem`                                                              | 10                                            |
| The device's own calls (log out, setup, vault archive, pushkey, `/space-copy`) | 30 together                                   |
| `/space-copy`                                                                  | also 3 a minute and 10 an hour per member     |
| `/space-copy/read`                                                             | 10 an hour per member                         |

Past a limit the answer is 429 `rate_limited`.

## Count-listener routes

On the count listener only, at `COUNT_HOST`, which Synapse's pusher whitelist names (10.250.38.19 on network `chat`):
`POST /_matrix/push/v1/notify`, and the API's `POST /count`, `POST /sessions/end`, `POST /accounts/erase`,
`POST /accounts/passkeys`, `POST /accounts/passkeys/forget` and `POST /accounts/passkeys/forget-retired`.

| Route                               | Envelope (kid `api`, audience `chat-door`) | Exact fields             | Burns jti | Effect                                                                                            |
| ----------------------------------- | ------------------------------------------ | ------------------------ | --------- | ------------------------------------------------------------------------------------------------- |
| `/count`                            | `count`                                    | `cmd`, `did`             | no        | Read-only; see `src/count.ts`                                                                     |
| `/sessions/end`                     | `end_sessions`                             | `cmd`, `sessionRef`      | yes       | Ends every row that unset.sh session signed in as, as Log out does                                |
| `/accounts/erase`                   | `erase`                                    | `cmd`, `localpart`       | yes       | Deletes every browser row, lock key, setup claim, pushkey and passkey                             |
| `/accounts/passkeys`                | `passkeys`                                 | `cmd`, `localpart`       | no        | Lists the member's chat passkeys for Security settings                                            |
| `/accounts/passkeys/forget`         | `forget_passkey`                           | `cmd`, `localpart`, `id` | yes       | Deletes that passkey and wrapped key if the member's (404 otherwise); answers how many are `left` |
| `/accounts/passkeys/forget-retired` | `forget_retired`                           | `cmd`, `localpart`       | yes       | Deletes the member's retired passkeys with their message history                                  |

The API checks the unset.sh step-up before the passkey calls.
