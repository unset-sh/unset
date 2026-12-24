# web

Unset's SvelteKit application: routes, server rendering, screens, web sessions and the web image. This folder is
`apps/web` in [unset-sh/unset](https://github.com/unset-sh/unset).

It keeps the session cookie and calls [the API](../api) over the internal API. What each route and screen does is in
[docs/README.md](../../docs/README.md).

A signed-out visitor at `/` sees a short public page with a sign-in link and no form; a member sees their own welcome
page. The visitor's words are a placeholder in `src/lib/homepage-text.ts`. See
[the app shell](docs/site/running.md#the-app-shell).

## Responsibility

Keep the complete web application together. Routes decode a web request and present the result. Authoritative
operations stay in `apps/api`.

| Belongs here                                                      | Boundary                                          |
| ----------------------------------------------------------------- | ------------------------------------------------- |
| SvelteKit routes, SSR, layouts and request/response presentation  | The web framework and browser delivery            |
| Feature screens, navigation, interactions and client state        | Web product experience                            |
| Web sessions, form decoding and web-specific edge adapters        | Validated web requests and responses              |
| Client capability interfaces and their backend/device adapters    | Stable product concepts for components            |
| Messaging screens and device-side protocol/encryption integration | Device responsibilities stay on the device        |
| Web tests and the web image build                                 | Verifiable web behaviour and releasable artifacts |

Browser code and server rendering do not import the server's database drivers or domain modules. Server rendering
calls the internal API through Eden Treaty over mutual TLS, forwarding the member's session, against the type
`@unset-sh/api/app` (compiled from the API's routes by `bun run generate`, not committed). Eden, Elysia and that type are imported
only from `src/lib/server/backend/`.

## What it is built with

SvelteKit 3.5.3 on Svelte 5.59.2 and Vite 8. Configuration lives in `vite.config.ts`, passed to `sveltekit()`.
Shared modules are imported as `#lib`. Tailwind 4 and brand's stylesheets come from `@unset-sh/ui/theme.css`, imported first in `src/app.css`.
The production entry is `server.ts`: adapter-node's custom server around the build's handler, owning only what no hook
can do (settings check, the headers every file carries, the host check, agents' calls, listen and drain). Settings and the request path are in [docs/site/running.md](docs/site/running.md).

Source layout and rules:

- Use `#lib/...` imports with extensions, never `$lib`. Route types use `./$types`. Do not add `svelte.config.js`.
- Browser-safe code stays in `src/lib/`; server-only work in `src/lib/server/`.
- A feature's logic, tests and Svelte components live together in `src/lib/<feature>/` (`card-board/`,
  `image-library/`, `shell/`). The pinned shadcn-svelte copies and the icon live in
  [packages/ui](../../packages/ui/AGENTS.md) (`@unset-sh/ui/components/...`); app components that compose them and
  belong to no one feature sit in `src/lib/components/`.
- The copies in `packages/ui/src/lib/components/ui/` are recorded in its `source.json` with import rewrites from
  `packages/ui/components.json`. Brand is to be reworked around the official shadcn-svelte workflow; update component
  sources, provenance and checks together as that migration reaches web. The existing copy pipeline is current
  implementation context, not a permanent block on the selected workflow.
- A load that failed never draws as empty: its loader returns `null`, not `[]`, and the page shows
  `lib/components/load-problem/load-problem.svelte` (what couldn't load, nothing was changed, Try again).
- Preserve the checked `/sharing/unset.png` copy of the default sharing card. Avoid token forks, runtime asset CDNs and
  another behaviour library.
- Which skills and tools fit each kind of web change: [docs/skills-and-tools.md](docs/skills-and-tools.md).

## Working here

From the repository root, `bun install`. Then, in this folder:

```sh
bun run check   # prepare, svelte-check on TypeScript 7 (--tsgo), dependency-cruiser boundaries, vite build
bun run test    # prepare, vite build, Vitest on Node with coverage (the root's bun test skips apps/web)
bun run dev     # Vite's dev server
bun run start   # bun server.ts, after bun run build
```

`check` and `test` first generate what web depends on, so they work on a clean checkout ([Testing](../../docs/testing.md)).

`bun run e2e` runs Playwright (`e2e/`) against `deploy/environments/chatbrowser` after its `up.sh`; see
[Testing](../../docs/testing.md#web-end-to-end-projects). Gate tests need the build. Valkey tests need their disposable
service and fail rather than skip without it.

`typescript` in this package stays on 6.0.3 because SvelteKit loads that compiler API. The checker is TypeScript 7.

The image is built from the repository root, and it needs no package token:

```sh
docker build -f apps/web/Dockerfile .
```

Read [AGENTS.md](AGENTS.md) before changing a boundary. [How Unset fits together](../../docs/README.md) lists the rest of
the workspace.

## Licence

Copyright (c) 2026 Alex (Undefined6799). First-party work is [AGPL-3.0-only](../../LICENSE). Outside code
contributions are not accepted for now ([CONTRIBUTING.md](../../CONTRIBUTING.md)). Third-party work keeps its own licence.
