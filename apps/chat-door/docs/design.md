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
files. Every POST must come from the door's own origin. A refusal is an RFC 9457 problem document
(`application/problem+json`: `type`, `title`, `status` and `code`, a fixed word) and carries no ticket, token, key, DID
or chat id. Each request runs under its request id (`x-request-id` from the edge, or a new one): its log lines carry it,
and the door sends it on with each call to the API.

## Internal callers (`src/upstream.ts`)

Two callers, each signing with the door's Ed25519 key (kid `door`): Synapse's ticket login (`org.unset.door`, the
browser's ticket inside the door's envelope), `/logout` and a reset's vault check on its client listener; and the API's
lookups and device ends for the member a browser signed in as (`/chat-door/contacts`, `names`, `devices/end`,
`passkeys`, `setup`, `blocks`, `reports`, `space-copies`). Both are fixed, configured origins on internal networks, the
API's over mutual TLS outside dev and test, each call capped at 5 s. No token, localpart or DID is logged.

## Limits (`src/domain/limit.ts`)

Per-browser limits count in memory. Web's limiter (`apps/web` http/limits) keeps its shared buckets in Valkey, which the
door does not have.
