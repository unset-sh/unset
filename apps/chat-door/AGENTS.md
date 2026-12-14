# chat-door

Apply the [root instructions](../../AGENTS.md). This app is unset.cc's public door for chat (private chat plan, Alex,
2026-12-02, after old ADRs 0093 to 0115 in `Undefined6799/unset`). It redeems the API's sign-in ticket by signing the
browser's device in on Synapse with it (the module's ticket login, `apps/chat-server-policy`), keeps each browser's
chat device and sealed storage lock key in its own Postgres schema `door`, serves the built chat page (`apps/chat`)
under ADR 0099's CSP, runs the recovery-key setup claim, issues pushkeys, takes Synapse's counts on its internal count
listener, and asks the API for contacts and names and to end a device.

Use `api-engineer` for its routes, `data-engineer` for the `door` schema (its migrations live with the API's),
`platform-engineer` for its image and Compose service, and `code-security-reviewer` for any change to what it
accepts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- A ticket is the API's (role `api`, audience `chat-door`): the door checks it, compares its `state` with the one-time
  value cookie, and records its jti before anything acts. Then it forwards that same ticket to Synapse's `/login`
  (`org.unset.door`, `session: "login"`, which keeps a door envelope out of every UIA) inside its own envelope (role
  `door`, audience `chat-server`, exactly `ticket`), with the device id it chose; Synapse checks both, burns the ticket again and takes the member from it. The door also signs the
  `contact`, `name` and `end_device` asks for the API (naming the row's member and the ticket's `sessionRef`, which
  the API checks is one of that member's live unset.sh sessions for the lookups).
- A ticket's `gate` says what the API checked. `passkey`: the unset.sh step-up. `door`: only the session, for a member
  with an unset.cc chat passkey; the redeem then needs an assertion of one of their passkeys (`src/domain/passkey.ts`,
  challenge bound to the ticket's jti, `@simplewebauthn/server`) before the jti is burnt, and releases that passkey's
  wrapped recovery key, which only its PRF output in the page opens. A sign-in draws the 15-minute challenge
  `POST /passkeys` adds one with, and `/passkeys/forget` needs it live too (it does not take it); the API hears
  `passkeys yes` after one is kept and `no` before a forget. The member's unset.sh passkey unlocks too (rp `web`): the
  page asks for it through Related Origin Requests with their PRF salt (`door.prf_salt`, given by `/sign-in/passkeys`
  only to the hop's browser and by `/passkeys/salt` within the challenge), `/passkeys/link` keeps its wrapped key, and
  the API's `verify_passkey` ask checks each of its assertions against Better Auth's passkey. A new recovery key retires the member's
  passkeys (`door.retired_passkey`) instead of deleting them: `/passkeys/retired` draws its own five-minute challenge
  for them, and `/passkeys/retired/open` gives a verified one's old wrapped keys back. Setup's claim lasts two minutes, renewed every 30 s by
  the open page, given back by its `pagehide` keepalive fetch, and taken over by `takeOver: true`; `/setup/release` with
  `saved: true` follows a written vault, so the API then hears `setup key_saved`; `/setup/interrupted` tells it `needs_attention`. The API adds a chat passkey to
  a saved key to answer `ready`. A redeem's `reset`, a second ticket of the same hop and member gated `reset` (an unset.sh
  assertion made for this hop), burnt like a sign-in's, comes back as `resetEnvelope` for "Start setup again"'s
  cross-signing reset (`resetAuth`, Synapse's `org.unset.reset`), only in a tab and only while the account's key backup
  and default secret storage key both answer 404 to the token the redeem just minted. A hop's `force-reset` ("Lost
  your passkey and recovery key?") asks unset.sh for the API's erase-key ticket instead; the redeem's `forceReset`
  brings it back and the door answers `forceResetEnvelope`, its envelope around it, only for the member a step-up
  ticket (gate `passkey`) just signed in, never in the box. The door holds no erase key: Synapse's
  `org.unset.force_reset` checks both. `POST /vault/archive` has Synapse's module append the member's current vault to
  their archive (the door's `archive_vault` envelope). The door keeps no setup state of its own beyond the claim.
- A device id is drawn here (16 of `A-Z0-9`) and never given to another row; a browser's next sign-in for the same
  member reuses it, so its keys and store survive a session's end (`session_lifetime`, 24 hours). Log out has the API
  end the device (only its ticket can sign in to do that) before the row and its lock key go. The door holds a token
  only within the call that minted it.
- The page is served at `/`, at `/dm/<did>` (a Message link) and at `/setup` (onboarding's setup tab), with `WEB_ORIGIN` written into its
  `unset-web-origin` meta at start, the one origin the box talks to.
- `/block` and `/report` ask the API to block or report a chat partner as the row's member (`block` and `report`
  envelopes naming the partner's localpart; a report's reason and the text the page decrypted ride beside it).
- `/space-copy/status`, `/space-copy` and `/space-copy/read` carry the member's encrypted key copy between the page
  and the API's `space_copy` envelopes (`op`: status, save, read), which keep it in the member's own atproto space;
  the file is ciphertext only the recovery key opens, at most 5 MiB in base64url. `/space-copy` names its device in
  the query (`?deviceId=`), so its origin, cookie, device row, member limits and declared length are all checked in
  `onRequest`, before its body is read; a refused one is never read. Every other POST body is held to 8 KiB before it
  is read, and a chunked one is refused (411).
- Every POST that acts for a browser is limited per browser in memory (`src/domain/limit.ts`), before its device is
  looked up: `/chat-id` and `/chat-name` (120 a minute together), `/block` and `/report` (10 together, then 20 per
  member across their browsers), `/sign-in/redeem` (10), and the device's own calls (log out, setup, the vault archive,
  a pushkey, `/space-copy`: 30 together). `/space-copy` is also held to 3 a minute and 10 an hour per member, and
  `/space-copy/read` to 10 an hour per member; past a limit the answer is 429 `rate_limited`.
- Every POST must carry this origin. `/?dock` is the one answer unset.sh may frame; every other answer has
  `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- The count routes (`POST /_matrix/push/v1/notify`, and the API's `POST /count`) and the API's `POST /sessions/end` are
  on the count listener only, at `COUNT_HOST`, which Synapse's pusher whitelist names (10.250.38.19 on network `chat`).
  `/sessions/end` takes the API's `end_sessions` envelope (role `api`, audience `chat-door`, exactly `cmd` and
  `sessionRef`), burns its jti, and ends every row that unset.sh session signed in as Log out does.
  `/count` takes the API's `count` envelope the same way (exactly `cmd` and `did`), without a burn: see `src/count.ts`.
  `/accounts/erase` takes the API's `erase` envelope (exactly `cmd` and `localpart`), burns its jti, and deletes every
  browser row, lock key, setup claim, pushkey and passkey the door keeps for that member.
  `/accounts/passkeys` takes `passkeys` (exactly `cmd` and `localpart`, not burnt, read-only as `/count`) and lists
  that member's chat passkeys for unset.sh's Security settings; `/accounts/passkeys/forget` takes `forget_passkey`
  (exactly `cmd`, `localpart` and `id`), burns its jti, deletes that one passkey with its wrapped key when it is the
  member's (404 otherwise) and answers how many are `left`. `/accounts/passkeys/forget-retired` takes `forget_retired` (exactly
  `cmd` and `localpart`), burns its jti and deletes the member's retired passkeys with their message history. The API checks the unset.sh step-up first.
- Elysia stays in `src/routes.ts` and `src/count.ts`, Postgres in `src/store.ts`, the internal callers in
  `src/upstream.ts` (`.dependency-cruiser.cjs`, and eslint for `fetch`). No token, lock key, DID, chat id or cookie
  in a log line or error.

## Completion checks

Run `bun run check` here (types, boundaries and tests). The store tests in `test/` need Postgres: from the repository
root's compose, `PGHOST=127.0.0.1 PGPORT=25432 PGUSER=postgres PGPASSWORD=local-only bun run test`. After a Dockerfile
change, build from the root: `docker build -f apps/chat-door/Dockerfile .`.
