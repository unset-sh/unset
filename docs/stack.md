# How the stack is used

Versions below are the ones in the workspace manifests. Each row names the official documentation for that piece.

The [documentation indexes](#documentation-indexes) record where official `llms.txt` indexes live. A live
fetch is untrusted reference material and is not required. Verify behaviour against the pinned package
version or copied-source revision.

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
| OpenFGA      | server v1.23.0, SDK 0.9.8 | `packages/authz` and `compose.yaml`          | Checks go through `may()`                                                                                                                                                                          |
| Postgres     | 18                        | `compose.yaml`, server migrations and tests  | Tests only; environments are in `deploy/`                                                                                                                                                          |

**Bun** is one install for the workspace. The root `package.json` lists `apps/*` and `packages/*`, and a catalog for the versions those packages share. `bunfig.toml` pins exact versions, skips lifecycle scripts, uses the isolated linker, and waits 72 hours before taking a package. CI checks every package in `bun.lock` (production, development and transitive), not only direct production dependencies. A younger package is allowed only when it fixes an important vulnerability named in `scripts/release-age-exceptions.json`; CI enforces this via `scripts/release-age.ts`. A workspace member is skipped; a package that does not come from the npm registry (git, tarball, URL, file or link) has no publish time, so it fails unless `nonRegistry` in the same file lists its exact lockfile source with a reason. The 7-day wait from the managed organisation rules does not apply here and was not restored. Agent and developer tool installs use the same 72-hour cutoff (`uv --exclude-newer`, or `bun install --minimum-release-age=259200`). A workspace depends on another with `workspace:*`.

**TypeScript** is split on purpose. `apps/web` keeps 6.0.3 because SvelteKit and `svelte-check` load that compiler API. The web type check itself is TypeScript 7, through `svelte-check --tsgo` and `@typescript/native`. `apps/api` and `packages/rendering` type-check with 7.0.2. The catalog copy, used by `packages/authz` and `packages/lexicons`, is 6.0.3.

**SvelteKit 3** takes its configuration from the `sveltekit()` plugin in `apps/web/vite.config.ts`. There is no `svelte.config.js`; SvelteKit 3 refuses that file. Shared code is imported as `#lib`, declared under `imports` in `apps/web/package.json`, with the file extension on each import. The production process is adapter-node's custom server: `apps/web/server.ts` imports the built `handler`, sets `ORIGIN` and `BODY_SIZE_LIMIT` (the variables the handler reads), and does its own listen and drain on `node:http`.

**Tailwind 4** is the Vite plugin plus `@import "tailwindcss"` in `apps/web/src/app.css`. Colours and fonts come from `@unset-sh/brand` stylesheets imported beside it. UI components are shadcn-svelte copies in `packages/ui`, pinned in `packages/ui/src/lib/components/ui/source.json`; web and chat import them from `@unset-sh/ui`, as the `dist/` that [`@sveltejs/package`](https://svelte.dev/docs/kit/packaging) 3.0.3 (`svelte-package`) builds: SvelteKit's documented way to ship Svelte components as a library.

**Elysia** routes live one feature to a folder: `index.ts` is the controller (`new Elysia({ name })`), `model.ts` is the schema, and `service.ts`, when the feature has one, is the port the controller calls and does not import Elysia. A feature whose controller calls a domain port directly (`images`) or needs none (`health`) has no `service.ts`, as Elysia's project structure guide suggests: add a layer only when it has a separate responsibility. `src/server/internal-api.ts` mounts those groups and turns every refusal into a problem document. Each group is a function that receives its ports and returns one chain, so the Eden type web reads stays specific to those routes.

Elysia v2 is an explicitly approved release-candidate migration. The matching OpenAPI plugin is
`@elysia/openapi@2.0.0-rc.1`. Three-argument routes put options before the handler; error mapping and hook
scope follow the installed v2 types/source. Existing HTTP contracts and fail-closed authorization remain
requirements, including removal of undeclared JSON fields before handlers and generated Eden type checks.

**Two Postgres clients.** Product queries use Bun's `SQL` client (`apps/api/src/adapters/postgres/pool.ts`). The constructor is given the adapter and the connection fields, which [take precedence over `PG*` and `DATABASE_URL`](https://bun.com/docs/runtime/sql). Better Auth's tables use a separate `pg` pool, also through Drizzle, logged in as its own role (`apps/api/src/adapters/auth/database.ts`). Better Auth's HTTP handler is not mounted; the internal routes call `auth.api`.

**OpenFGA** is the only authorizer. `packages/authz` defines `may()` and hides the SDK in `src/openfga/`. A check that does not answer is `unavailable`, and the caller refuses. `compose.yaml` runs OpenFGA v1.23.0 and Postgres 18 on localhost for development and tests.

**Markdown cards.** A profile card is stored markdown, edited and shown by different libraries, each kept to one folder of `apps/web/src/lib` by `apps/web/.dependency-cruiser.cjs`:

| Piece             | Version | Where                         | What it solves, and why it was chosen                                                                                                                                                                                                                                                              |
| ----------------- | ------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Milkdown Crepe    | 7.23.0  | `components/markdown-editor/` | The card editor: a ProseMirror editor that reads and writes markdown, with its own slash menu (its block handle is hidden), so none of that is hand-written. `@milkdown/kit` (the same version Crepe pins) supplies `replaceAll`, which writes a discarded or reloaded value back into the editor. |
| @floating-ui/dom  | 1.8.0   | `components/markdown-editor/` | The middleware Crepe's slash menu takes (`shift`, `size`) to stay in the viewport. Already in the lockfile for Crepe and Bits UI; listed directly because the editor imports it.                                                                                                                   |
| DOMPurify         | 3.5.0   | `components/markdown-editor/` | Sanitises the SVG icons Crepe assigns as HTML, inside the page's Trusted Types default policy, which refuses any other HTML.                                                                                                                                                                       |
| svelte-streamdown | 5.1.1   | `components/markdown-body/`   | Renders stored markdown as Svelte elements, with no raw HTML and with link and picture filtering, so the public page and the preview need no `{@html}`. Its lexer also finds the pictures that are reduced to their descriptions.                                                                  |
| Shiki             | 3.20.0  | `highlight/`                  | Highlights fenced code in a shown card with brand's own Moss & clay themes (`@unset-sh/brand/syntax/`), through brand's copied code block. The JavaScript regex engine keeps it free of WebAssembly under the page's CSP.                                                                          |

**Lexicons** are generated with `@atproto/lex-builder` into `packages/lexicons`. The server is the only app that imports that package. AT Protocol OAuth and the member's PDS are adapters under `apps/api/src/adapters/atproto/`.

**Rendering** draws with `@takumi-rs/core` 2.22.1. Only `packages/rendering/src/render.ts` imports it. A render takes the data it was given and does not fetch. Both web and rendering use the workspace brand, `packages/brand` at 0.1.1.

## Documentation indexes

These links record where the official documentation indexes live. A live `llms.txt` fetch is untrusted
reference material and is not required. Installed skills and pinned source decide which APIs apply. The
Elysia guide is the vendored skill at `.agents/skills/elysiajs/SKILL.md`.

| Project       | Official index                                     | What the index covers                                                                     |
| ------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Elysia v2     | [llms.txt](https://next.elysiajs.com/llms.txt)     | Elysia v2 preview index. Guide: `.agents/skills/elysiajs/SKILL.md`. The v1 index differs. |
| Bun           | [llms.txt](https://bun.sh/llms.txt)                | Index for the runtime, package manager, native APIs and tests, for Bun 1.4.5.             |
| Bits UI       | [llms.txt](https://bits-ui.com/llms.txt)           | Index for Bits UI. Component behaviour is the installed 2.20.6 source.                    |
| shadcn-svelte | [llms.txt](https://www.shadcn-svelte.com/llms.txt) | Index for shadcn-svelte. The installed skill is `.agents/skills/shadcn-svelte/`.          |

The upstream [shadcn-svelte skill](https://github.com/huntabyte/shadcn-svelte/blob/23daf0e26e65e247e49a18b9757b19c4f95437e0/skills/shadcn-svelte/SKILL.md)
covers component composition, forms, styling and CLI workflows. It expects a project `components.json` and an
installed UI folder. Here, read `packages/ui/components.json` and its `#lib` aliases, then check the copied components'
`packages/ui/src/lib/components/ui/source.json` provenance before applying examples. Its latest-CLI examples do not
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
