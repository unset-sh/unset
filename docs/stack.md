# How the stack is used

Versions below are the ones in the workspace manifests. Each row names the official documentation this tree follows.

Before implementing or reviewing a feature, consult the relevant [documentation index](#documentation-indexes)
and its linked feature pages. Verify their guidance against the pinned package version or copied-source revision.

| Piece        | Version                   | Where                                        | Documentation                                                                                                                                                                                      |
| ------------ | ------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bun          | 1.4.5 (`.bun-version`)    | The runtime, the install and `bun test`      | [Workspaces](https://bun.com/docs/pm/workspaces), [test runner](https://bun.com/docs/test), [SQL](https://bun.com/docs/runtime/sql)                                                                |
| TypeScript   | 6.0.3 and 7.0.2           | See below                                    | [SvelteKit 3 migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3) requires TypeScript 6 or newer                                                                                       |
| Svelte       | 5.57.3                    | `apps/web` screens, runes such as `$props()` | SvelteKit 3 requires Svelte 5.57.1 or newer                                                                                                                                                        |
| SvelteKit    | 3.2.0                     | `apps/web`                                   | [Migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3), [`sveltekit()`](https://svelte.dev/docs/kit/@sveltejs-kit-vite)                                                                 |
| adapter-node | 6.0.2                     | `apps/web/server.ts`                         | [Custom server](https://svelte.dev/docs/kit/adapter-node)                                                                                                                                          |
| Vite         | 8.3.8                     | `apps/web/vite.config.ts`                    | Bundled with SvelteKit 3 (Vite 8 or newer)                                                                                                                                                         |
| Tailwind CSS | 4.3.5                     | `apps/web/src/app.css`                       | [Vite plugin](https://tailwindcss.com/docs/installation/using-vite)                                                                                                                                |
| Vitest       | 5.1.0                     | `apps/web` tests                             | Run with `bunx --bun vitest`; the root `bun test` also loads a file that imports `vitest` ([`--globals`](https://bun.com/docs/test))                                                               |
| Elysia       | 2.0.0-rc.6                | `apps/api/src/modules/`                      | [Feature layout](https://next.elysiajs.com/essential/best-practice.html); advisory scanners cannot map 1.x Elysia advisories onto this release candidate — watch via the dependency advisory check |
| Eden Treaty  | 2.0.0-rc.1                | `apps/web` calls the internal API            | Generated type in `apps/api/internal/app.d.ts`                                                                                                                                                     |
| Better Auth  | 1.7.25                    | `apps/api/src/adapters/auth/`                | Called through `auth.api`, with the bearer plugin                                                                                                                                                  |
| OpenFGA      | server v1.23.0, SDK 0.9.8 | `packages/access` and `compose.yaml`         | Checks go through `may()`                                                                                                                                                                          |
| Postgres     | 18                        | `compose.yaml`, server migrations and tests  | Tests only; environments are in `deploy/`                                                                                                                                                          |

**Bun** is one install for the workspace. The root `package.json` lists `apps/*` and `packages/*`, and a catalog for the versions those packages share. `bunfig.toml` pins exact versions, skips lifecycle scripts, uses the isolated linker, and waits 72 hours before taking a production package. A younger package is allowed only when it fixes an important vulnerability named in `scripts/release-age-exceptions.json`; CI enforces this via `scripts/release-age.ts`. The 7-day wait from the managed organisation rules does not apply here and was not restored. Agent and developer tool installs use the same 72-hour cutoff (`uv --exclude-newer`, or `bun install --minimum-release-age=259200`). A workspace depends on another with `workspace:*`.

**TypeScript** is split on purpose. `apps/web` keeps 6.0.3 because SvelteKit and `svelte-check` load that compiler API. The web type check itself is TypeScript 7, through `svelte-check --tsgo` and `@typescript/native`. `apps/api` and `packages/rendering` type-check with 7.0.2. The catalog copy, used by `packages/access` and `packages/lexicons`, is 6.0.3.

**SvelteKit 3** takes its configuration from the `sveltekit()` plugin in `apps/web/vite.config.ts`. There is no `svelte.config.js`; SvelteKit 3 refuses that file. Shared code is imported as `#lib`, declared under `imports` in `apps/web/package.json`, with the file extension on each import. The production process is adapter-node's custom server: `apps/web/server.ts` imports the built `handler`, sets `ORIGIN` and `BODY_SIZE_LIMIT` (the variables the handler reads), and does its own listen and drain on `node:http`.

**Tailwind 4** is the Vite plugin plus `@import "tailwindcss"` in `apps/web/src/app.css`. Colours and fonts come from `@unset-sh/brand` stylesheets imported beside it. UI components are shadcn-svelte copies pinned in `apps/web/src/lib/components/ui/source.json`.

**Elysia** routes live one feature to a folder: `index.ts` is the controller (`new Elysia({ name })`), `model.ts` is the schema, and `service.ts` is the port the controller calls and does not import Elysia. `src/server/internal-api.ts` mounts those groups and turns every refusal into a problem document. Each group is a function that receives its ports and returns one chain, so the Eden type web reads stays specific to those routes.

Elysia v2 is an explicitly approved release-candidate migration. The matching OpenAPI plugin is
`@elysia/openapi@2.0.0-rc.1`. Three-argument routes put options before the handler; error mapping and hook
scope follow the installed v2 types/source. Existing HTTP contracts and fail-closed authorization remain
requirements, including removal of undeclared JSON fields before handlers and generated Eden type checks.

**Two Postgres clients.** Product queries use Bun's `SQL` client (`apps/api/src/adapters/postgres/pool.ts`). The constructor is given the adapter and the connection fields, which [take precedence over `PG*` and `DATABASE_URL`](https://bun.com/docs/runtime/sql). Better Auth's tables use a separate `pg` pool, also through Drizzle, logged in as its own role (`apps/api/src/adapters/auth/database.ts`). Better Auth's HTTP handler is not mounted; the internal routes call `auth.api`.

**OpenFGA** is the only authorizer. `packages/access` defines `may()` and hides the SDK in `src/openfga/`. A check that does not answer is `unavailable`, and the caller refuses. `compose.yaml` runs OpenFGA v1.23.0 and Postgres 18 on localhost for development and tests.

**Lexicons** are generated with `@atproto/lex-builder` into `packages/lexicons`. The server is the only app that imports that package. AT Protocol OAuth and the member's PDS are adapters under `apps/api/src/adapters/atproto/`.

**Rendering** draws with `@takumi-rs/core` 2.22.1. Only `packages/rendering/src/render.ts` imports it. A render takes the data it was given and does not fetch. Both web and rendering use the workspace brand, `packages/brand` at 0.1.1.

## Documentation indexes

These official indexes point to the feature documentation to consult before implementation or review. Read the
relevant linked pages, not only the index. They track upstream documentation; the workspace's pinned versions and
copied-source manifests determine which APIs apply here. Use matching upstream source when the live docs differ.

| Project       | Official index                                     | Supporting reference and relevance                                                                                                                                                                                  |
| ------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Elysia v2     | [llms.txt](https://next.elysiajs.com/llms.txt)     | [Official migration skill](https://next.elysiajs.com/.well-known/agent-skills/elysia-2/SKILL.md); verify examples against Elysia 2.0.0-rc.6 and matching Eden/OpenAPI. The v1 index describes different signatures. |
| Bun           | [llms.txt](https://bun.sh/llms.txt)                | Runtime, package manager, native APIs and tests; follow the linked feature pages for Bun 1.4.5.                                                                                                                     |
| Bits UI       | [llms.txt](https://bits-ui.com/llms.txt)           | [LLM documentation guide](https://www.bits-ui.com/docs/llms); verify component APIs and interaction behavior against the installed 2.20.6 source.                                                                   |
| shadcn-svelte | [llms.txt](https://www.shadcn-svelte.com/llms.txt) | [Official skill guide](https://www.shadcn-svelte.com/docs/skills); relevant when using or changing this tree's shadcn-svelte components and patterns.                                                               |

The upstream [shadcn-svelte skill](https://github.com/huntabyte/shadcn-svelte/blob/23daf0e26e65e247e49a18b9757b19c4f95437e0/skills/shadcn-svelte/SKILL.md)
covers component composition, forms, styling and CLI workflows. It expects a project `components.json` and an
installed UI folder. Here, read `apps/web/components.json` and its `#lib` aliases, then check the copied components'
`apps/web/src/lib/components/ui/source.json` provenance before applying examples. Its latest-CLI examples do not
replace this repository's pinning and copied-source rules. Consult it for relevant UI work.

The official `skills@1.9.0` CLI installed the project copy in `.agents/skills/shadcn-svelte/`; Claude Code's
`.claude/skills/shadcn-svelte` links to that same directory. `skills-lock.json` pins the upstream commit and content
hash. The copied files are excluded from formatting and linting to preserve their upstream bytes. The adjacent
[MIT notice](../.agents/skills/shadcn-svelte.LICENSE) is copied from the same revision's
[upstream license](https://github.com/huntabyte/shadcn-svelte/blob/23daf0e26e65e247e49a18b9757b19c4f95437e0/LICENSE.md).

Check the installed copy with the official CLI:

```sh
DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 bun x --bun --ignore-scripts skills@1.9.0 list --agent codex claude-code --json
```

The `shadcn-svelte` entry must include both agents and report `"status": "tracked"`: the CLI checks that the skill
exists and its folder hash matches the lock. A missing entry or another status needs investigation before use.
The organisation skills have their own agent-kit copy check and are not tracked by this separate CLI lock.
