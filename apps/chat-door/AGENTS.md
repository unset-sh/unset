# chat-door

Apply the [root instructions](../../AGENTS.md). This app is unset.cc's public door for chat (private chat plan, Alex,
2026-12-02, after old ADRs 0093 to 0115 in `Undefined6799/unset`). It redeems the API's sign-in ticket by signing the
browser's device in on Synapse (the module's ticket login, `apps/chat-server-policy`), keeps each browser's chat device
and sealed storage lock key in its own Postgres schema `door`, serves the built chat page (`apps/chat`) under ADR 0099's
CSP, runs the recovery-key setup claim, issues pushkeys, takes Synapse's counts on its internal count listener, and asks
the API for contacts and names and to end a device.

Use `api-engineer` for its routes, `data-engineer` for the `door` schema (its migrations live in `packages/db`),
`platform-engineer` for its image and Compose service, and `code-security-reviewer` for any change to what it
accepts, through the [specialist guide](../../.agents/specialists/README.md).

How the modules fit, with the envelope, route and limit details: [design notes](docs/design.md). Read them before
changing a route.

## Local rules

- A ticket is the API's (kid `api`, audience `chat-door`). Check it, compare its `state` with the one-time value cookie
  and record its jti before anything acts. Forward that same ticket to Synapse's `/login` inside the door's envelope
  (kid `door`, audience `chat-server`, exactly `ticket`). The door never names the member.
- A ticket's `gate` is what the API checked. A `door` gate needs an assertion of one of the member's chat passkeys
  (`src/domain/passkey.ts`) before the jti is burnt. The PRF output stays in the page; neither the door nor its database
  can open a wrapped key. A new recovery key retires the member's passkeys instead of deleting them.
- Reset and force-reset envelopes go only to the member and hop the design notes name. The door holds no erase key and
  keeps no setup state beyond the claim.
- A device id is drawn here (16 of `A-Z0-9`) and never given to another row. Log out has the API end the device before
  the row and its lock key go. Hold a token only within the call that minted it.
- Serve the page only at `/`, `/dm/<did>` and `/setup`, with `WEB_ORIGIN` written into its `unset-web-origin` meta at
  start.
- Check origin, cookie, device row, member limits and declared length in `onRequest` before reading a body. Hold every
  POST body to 8 KiB (`/space-copy`: 5 MiB in base64url) and refuse a chunked one (411).
- Limit every POST that acts for a browser per browser in memory (`src/domain/limit.ts`), before its device is looked
  up. Past a limit answer 429 `rate_limited`. The per-route numbers are in the design notes.
- Every POST must carry this origin. `/?dock` is the one answer unset.sh may frame; every other answer has
  `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- The count routes, `/sessions/end`, `/accounts/*` and `POST /_matrix/push/v1/notify` stay on the count listener at
  `COUNT_HOST`, which Synapse's pusher whitelist names. Each takes the API's envelope (kid `api`, audience `chat-door`)
  with exactly the fields the design notes list, and burns its jti unless the notes say it is read-only.
- Elysia stays in `src/routes.ts` and `src/count.ts`, Postgres in `src/store.ts`, the internal callers in
  `src/upstream.ts` (`.dependency-cruiser.cjs`, and eslint for `fetch`). No token, lock key, DID, chat id or cookie
  in a log line or error.

## Completion checks

Run `bun run check` here (types, boundaries and tests). The store tests in `test/` need Postgres: from the repository
root's compose, `PGHOST=127.0.0.1 PGPORT=25432 PGUSER=postgres PGPASSWORD=local-only bun run test`. After a Dockerfile
change, build from the root: `docker build -f apps/chat-door/Dockerfile .`.
