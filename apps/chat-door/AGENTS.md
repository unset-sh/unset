# chat-door

Apply the [root instructions](../../AGENTS.md). This app is unset.cc's public door for chat (private chat plan, Alex,
2026-12-02, after old ADRs 0093 to 0115 in `Undefined6799/unset`). It redeems the API's sign-in ticket and has
chat-admin mint the browser's session, keeps each browser's chat device and sealed storage lock key in its own
Postgres schema `door`, serves the built chat page (`apps/chat`) under ADR 0099's CSP, runs the recovery-key setup
claim, issues pushkeys, takes Synapse's counts on its internal count listener, and asks the API for contacts and names.

Use `api-engineer` for its routes, `data-engineer` for the `door` schema (its migrations live with the API's),
`platform-engineer` for its image and Compose service, and `code-security-reviewer` for any change to what it
accepts, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- A ticket is the API's (kid `api`, audience `chat-door`): the door checks it, compares its `state` with the one-time
  value cookie, and records its jti before anything acts. The door signs only `mint_session` (carrying that same
  ticket, which chat-admin checks again and takes the member from) and `revoke_session` for chat-admin, and the
  `contact` and `name` lookups for the API (naming the row's member and the ticket's `sessionRef`, which the API
  checks is one of that member's live unset.sh sessions), with its own key (kid `door`).
- A device id is drawn here (16 of `A-Z0-9`) and never given to another row. Log out revokes the session before the
  row and its lock key go.
- The page is served at `/` and at `/dm/<did>` (a Message link), with `WEB_ORIGIN` written into its
  `unset-web-origin` meta at start, the one origin the box talks to.
- `/chat-id` and `/chat-name` (120 a minute together) and `/sign-in/redeem` (10) are limited per browser in memory
  (`src/domain/limit.ts`); past the limit the answer is 429 `rate_limited`.
- Every POST must carry this origin. `/?dock` is the one answer unset.sh may frame; every other answer has
  `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- The count routes (`POST /_matrix/push/v1/notify`, and the API's `POST /count`) and the API's `POST /sessions/end` are
  on the count listener only, at `COUNT_HOST`, which Synapse's pusher whitelist names (10.250.38.19 on network `chat`).
  `/sessions/end` takes the API's `end_sessions` envelope (kid `api`, audience `chat-door`, exactly `cmd` and
  `sessionRef`), burns its jti, and ends every row that unset.sh session signed in as Log out does.
  `/count` takes the API's `count` envelope the same way (exactly `cmd` and `did`), without a burn: see `src/count.ts`.
- Elysia stays in `src/routes.ts` and `src/count.ts`, Postgres in `src/store.ts`, the internal callers in
  `src/upstream.ts` (`.dependency-cruiser.cjs`, and eslint for `fetch`). No token, lock key, DID, chat id or cookie
  in a log line or error.

## Completion checks

Run `bun run check` here (types, boundaries and tests). The store tests in `test/` need Postgres: from the repository
root's compose, `PGHOST=127.0.0.1 PGPORT=25432 PGUSER=postgres PGPASSWORD=local-only bun run test`. After a Dockerfile
change, build from the root: `docker build -f apps/chat-door/Dockerfile .`.
