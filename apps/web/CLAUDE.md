# CLAUDE.md: apps/web

## What this folder is

`apps/web` in `unset-sh/unset` (org-0020): Unset's complete SvelteKit web application and device-side integrations,
moved here from `unset-sh/web` with its history. The repository's own `CLAUDE.md` at the root says what the
workspace holds and its shared rules; these add web's own.

- **Belongs here:** routes, SSR, screens, components, interactions, web sessions, client capability interfaces,
  server/device adapters, messaging UI, web tests and the web image.
- **Does not belong here:** authoritative server operations, private data adapters or migrations (`apps/api`);
  environment topology (`deploy/`); canonical brand values (`packages/brand`) or shared automation
  (`unset-sh/tooling`).
- **Public pages:** the welcome page at `/` supplies server-rendered metadata, canonical URLs, robots and a
  sitemap through an explicit search policy. `packages/brand` supplies styles, identity assets and the standard
  sharing card. Web serves a copy at `/sharing/unset.png`, checked against the workspace source and its recorded
  hash. Public content routes can supply their own image URLs from `packages/rendering` when implemented.

## Rules

- The original `Undefined6799/unset` stays read-only. Alex, 2026-11-23: reuse its code wherever it fits rather
  than reinvent it ("the idea is to reuse as much code as possible while doing that migration"). Copy the
  files and tests a change needs, change only what the move requires in a separate commit, cite the source
  path and commit, and note weak spots in agent-kit. Never copy a security weakness or relax an existing
  security boundary.
- Keep the complete SvelteKit app here. Organize meaningful features together; routes decode web requests and
  present results. Backend owns authoritative operations. Browser and SSR code never import its private adapters.
- Keep screens independent of provider SDKs through purposeful capability interfaces. Place concrete adapters
  on the server or device according to runtime and trust requirements; do not force every integration into backend.
- Preserve messaging origin, session and key isolation unless explicitly replaced by a reviewed decision.
  A single source repository does not require a single deployment origin. Device encryption keys stay on-device.
- Consume public brand artifacts instead of maintaining token copies. Validate untrusted runtime inputs; static
  types do not replace validation or backend authorization. Add meaningful browser/server import checks with code.
- The server's internal API type comes from the workspace as `@unset-sh/api/app` (its generated
  `apps/api/internal/app.d.ts`, types only), never a copy. Map every problem code a route declares in
  `src/lib/server/backend/accounts.ts`; the type check fails until you do. Routes take their types from `./$types`.
- Own web image builds and configuration/health contracts; `deploy/` owns selected releases and environment wiring.
- Human guides belong under `docs/` when needed. AI working notes and artifacts belong in agent-kit. Do not claim
  installed shared rules, automated adoption or release enforcement before they have been configured and verified.

## Commands

From this folder, after `bun install --frozen-lockfile` at the repository root:

```sh
bun run check   # svelte-check on TypeScript 7 (--tsgo), the boundary rules, vite build
bun run test    # web's tests alone, with Vitest under Bun
bun run dev     # Vite's dev server
bun run start   # bun server.ts: serve build/ (settings in docs/site/running.md)
```

The image is built from the repository root:
`docker build -f apps/web/Dockerfile .` (no package token: web's install reads only workspace packages);
`Dockerfile.dockerignore` beside it limits the context.

The root's `bun run check` runs every test once, with `bun test` after this folder's build; `bun run test` runs
web's alone under Vitest. `typescript` stays on 6 because SvelteKit and
svelte-check load its compiler API; the checker is TypeScript 7 as `@typescript/native` (`scripts/typescript.test.ts`).
Gate tests (`src/gate.test.ts`) run against the build. The root's ESLint and `bun fmt` lint and format this folder.

UI components are shadcn-svelte's, copied from `@unset-sh/brand`'s pinned gallery and styled only by brand's CSS
(`src/app.css`). `src/lib/components/ui/source.json` pins each file; never edit one there. To add one, copy it from the
brand tag the package is on, with the import rewrite `components.json` gives the shadcn-svelte CLI, and record it.
