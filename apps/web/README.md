# web

Unset's SvelteKit web application (`@unset-sh/web`): routes, server rendering, screens, web sessions and the web
image. It runs on Bun, in the [unset monorepo](../../README.md).

**Status: first slice.** Sign-in with an AT Protocol account (`/login`, `/auth/callback`), the member's own profile
page (`/profile`), sign-out (`/logout`) and `/health`. Components are shadcn-svelte's, copied from brand's gallery
and styled only by `@unset-sh/brand`'s CSS. More of [Undefined6799/unset](https://github.com/Undefined6799/unset),
which stays read-only, moves in step by step.

## Layout

| Folder                    | What it holds                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/routes/`             | Each route's load, actions and page; each `policy.ts` sets its rate limits, body size and session |
| `src/lib/server/`         | Server-only code: config, the log, sign-in and session cookies, HTTP policy                       |
| `src/lib/server/backend/` | The one client for the server (Eden over mutual TLS), with its error-code tables                  |
| `src/lib/components/`     | UI components; `ui/` is shadcn-svelte, pinned by hash in `ui/source.json`                         |
| `src/lib/errors/`         | The error catalog: the codes web shows and their messages                                         |
| `server.ts`               | `bun server.ts`: serves SvelteKit's built handler (settings in `docs/site/running.md`)            |

## How it talks to the server

The browser only talks to web. Web's server code calls [`apps/server`](../server) over a private network and
forwards the member's session as a bearer token, so the browser never holds a server credential. The client types
come from `@unset-sh/server/app`, the server's generated `App` type, so a changed route fails web's type check
until web handles it. Eden, Elysia and that type are imported only from `src/lib/server/backend/`
(`.dependency-cruiser.cjs`, proved by `scripts/boundaries.test.ts`); SvelteKit's build refuses `$lib/server` from
browser code.

[Deployment](https://github.com/unset-sh/deployment) selects and runs the image; web builds it from the
[`Dockerfile`](Dockerfile), from the repository root.

## Working here

The commands are in [CLAUDE.md](CLAUDE.md#commands); settings and the image are in
[docs/site/running.md](docs/site/running.md).

## Licence

Copyright (c) 2026 Alex (Undefined6799). First-party work is [AGPL-3.0-only](../../LICENSE). Outside code
contributions are not accepted for now. Third-party work keeps its own licence.
