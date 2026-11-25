# web

Unset's SvelteKit application: routes, server rendering, screens, web sessions and the web image. This folder is
`apps/web` in [unset-sh/unset](https://github.com/unset-sh/unset).

The process serves sign-in, the signed-in profile, logout and health. It keeps the session cookie and calls
[the server](../server) over the internal API. Further screens still move across from
[Undefined6799/unset](https://github.com/Undefined6799/unset), which stays read-only.

## Responsibility

Keep the complete web application together. Routes decode a web request and present the result. Authoritative
operations stay in `apps/server`.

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
`@unset-sh/server/app` (the generated `apps/server/api/internal/app.d.ts`). Eden, Elysia and that type are imported
only from `src/lib/server/backend/`.

## What it is built with

SvelteKit 3.2.0 on Svelte 5.57.3 and Vite 8. Configuration lives in `vite.config.ts`, passed to `sveltekit()`.
Shared modules are imported as `#lib`. Tailwind 4 comes from `@unset-sh/brand`'s stylesheets in `src/app.css`.
The production entry is `server.ts`: adapter-node's handler, with this process owning listen, headers and the
request log. Settings and the request path are in [docs/site/running.md](docs/site/running.md).

## Working here

From the repository root, `bun install`. Then, in this folder:

```sh
bun run check   # svelte-check on TypeScript 7 (--tsgo), dependency-cruiser boundaries, vite build
bun run test    # Vitest under Bun (the root's bun test runs every test)
bun run dev     # Vite's dev server
bun run start   # bun server.ts, after bun run build
```

`typescript` in this package stays on 6.0.3 because SvelteKit loads that compiler API. The checker is TypeScript 7.

The image is built from the repository root:
`docker build -f apps/web/Dockerfile --secret id=github_packages_token,env=GITHUB_PACKAGES_TOKEN .`.

Read [CLAUDE.md](CLAUDE.md) before changing a boundary. The root [README](../../README.md) lists the rest of the
workspace.

## Licence

Copyright (c) 2026 Alex (Undefined6799). First-party work is [AGPL-3.0-only](../../LICENSE). Outside code
contributions are not accepted for now. Third-party work keeps its own licence.
