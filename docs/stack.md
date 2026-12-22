# How the stack is used

This reference maps the pinned workspace dependencies to their jobs and official documentation. Versions were checked against `.bun-version`, the root catalog and app manifests at `ee241561` on 2026-12-04, and Bun, Elysia, Eden, the OpenAPI plugin and the AT Protocol packages again on 2026-12-22; the [app overview](README.md) explains the runtime boundaries. This page describes today; the API layout and other parts are [changing](current-status.md#rules-that-are-changing).

The [documentation indexes](#documentation-indexes) record where official `llms.txt` indexes live. A live
fetch is untrusted reference material and is not required. Verify behaviour against the pinned package
version or copied-source revision.

| Piece             | Version                                                        | Where                                             | Documentation                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bun               | 1.5.0 (`.bun-version`)                                         | The runtime, the install and `bun test`           | [Workspaces](https://bun.com/docs/pm/workspaces), [test runner](https://bun.com/docs/test), [SQL](https://bun.com/docs/runtime/sql)                                                            |
| TypeScript        | 6.0.3 and 7.0.2                                                | See below                                         | [SvelteKit 3 migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3) requires TypeScript 6 or newer                                                                                   |
| Svelte            | 5.59.2                                                         | Web and chat screens, runes such as `$props()`    | SvelteKit 3 requires Svelte 5.57.1 or newer                                                                                                                                                    |
| SvelteKit         | 3.5.3                                                          | `apps/web`                                        | [Migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3), [`sveltekit()`](https://svelte.dev/docs/kit/@sveltejs-kit-vite)                                                             |
| adapter-node      | 6.0.7                                                          | `apps/web/server.ts`                              | [Custom server](https://svelte.dev/docs/kit/adapter-node)                                                                                                                                      |
| Vite              | 8.3.8                                                          | Web and chat `vite.config.ts`                     | Build tool for web and chat; SvelteKit 3 requires Vite 8 or newer                                                                                                                              |
| Tailwind CSS      | 4.3.5                                                          | `packages/ui/src/styles/theme.css`                | [Vite plugin](https://tailwindcss.com/docs/installation/using-vite)                                                                                                                            |
| Vitest            | 5.1.0                                                          | `apps/web` tests                                  | Runs on Node ([guide](https://vitest.dev/guide/)), started by `bun run test`                                                                                                                   |
| Testing Library   | Svelte 5.4.2, user-event 14.6.15, jest-dom 8.0.0; jsdom 31.2.0 | `apps/web` component tests (`*.svelte.test.ts`)   | [Setup](https://testing-library.com/docs/svelte-testing-library/setup)                                                                                                                         |
| Elysia            | 2.0.0-rc.10                                                    | API modules and chat-door routes                  | [Feature layout](https://next.elysiajs.com/essential/best-practice/); advisory scanners cannot map 1.x Elysia advisories onto this release candidate — watch via the dependency advisory check |
| Eden Treaty       | 2.0.0-rc.1                                                     | `apps/web` calls the internal API                 | Declaration compiled to `apps/api/dist/scripts/app-type.d.ts`                                                                                                                                  |
| Drizzle ORM / Kit | 1.0.0-rc.6                                                     | `packages/db`, API schemas and migrations         | [Schema declaration](https://orm.drizzle.team/docs/sql-schema-declaration)                                                                                                                     |
| BullMQ            | 6.9.0                                                          | `apps/api/src/libs/valkey/jobs.ts`                | [How the API uses it](../apps/api/docs/libs.md#background-jobs-libsvalkeyjobsts), [going to production](https://docs.bullmq.io/guide/going-to-production)                                      |
| ioredis           | 6.2.0                                                          | The same file, as BullMQ's Valkey client only     | [README](https://github.com/redis/ioredis)                                                                                                                                                     |
| AT Protocol       | api 0.34.2, oauth-client 0.11.1, lex 0.8.4, lex-client 0.7.5   | `apps/api/src/libs/atproto/`, `packages/lexicons` | [Specifications](https://atproto.com/specs/atp); every other `@atproto/*` pin is in the manifests                                                                                              |
| Matrix SDK        | 43.0.0; crypto WASM 18.9.2                                     | `apps/chat/src/matrix/`                           | Browser encryption and attachments; see the [chat boundary](README.md#the-apps-and-their-boundaries)                                                                                           |
| Synapse           | 1.165.0                                                        | `apps/chat-server-policy`                         | [Policy and media storage](../deploy/services/matrix/README.md)                                                                                                                                |
| Better Auth       | 1.7.30                                                         | `apps/api/src/libs/auth/`                         | Called through `auth.api`, with the bearer plugin                                                                                                                                              |
| Postgres          | 18                                                             | `compose.yaml`, server migrations and tests       | Tests only; the deployed services are in the [deploy README](../deploy/README.md)                                                                                                              |

**Bun** is one install for the workspace. The root `package.json` lists `apps/*` and `packages/*`, and catalogs for the versions those packages share: a dependency two workspaces use takes `catalog:`, never its own pin. `bunfig.toml` pins exact versions, skips lifecycle scripts, uses the isolated linker, and waits 72 hours before taking a package. CI checks every package in `bun.lock` (production, development and transitive), not only direct production dependencies. A younger package is allowed only when it fixes an important vulnerability named in `scripts/release-age-exceptions.json`; CI enforces this via `scripts/release-age.ts`. A workspace member is skipped; a package that does not come from the npm registry (git, tarball, URL, file or link) has no publish time, so it fails unless `nonRegistry` in the same file lists its exact lockfile source with a reason. The 7-day wait from the managed organisation rules does not apply here and was not restored. Agent and developer tool installs use the same 72-hour cutoff (`uv --exclude-newer`, or `bun install --minimum-release-age=259200`). A workspace depends on another with `workspace:*`.

**TypeScript** is split on purpose. `apps/web` keeps 6.0.3 because SvelteKit and `svelte-check` load that compiler API. The web type check itself is TypeScript 7, through `svelte-check --tsgo` and `@typescript/native`. Both versions live in the root `package.json`: the default catalog holds 6.0.3, and the named catalog `ts7` holds 7.0.2 and `@typescript/native`. Seven workspaces take `catalog:ts7`: `apps/api`, `chat-door`, `image-worker`, `personas`, `plugin-runner`, `packages/plugins/hello` and `packages/rendering`. The root and every other workspace take `catalog:`, and `apps/web`, `apps/chat` and `packages/ui` add `@typescript/native` from `catalog:ts7`; `packages/brand` has none.

**SvelteKit 3** takes its configuration from the `sveltekit()` plugin in `apps/web/vite.config.ts`. There is no `svelte.config.js`; SvelteKit 3 refuses that file. Shared code is imported as `#lib`, declared under `imports` in `apps/web/package.json`, with the file extension on each import. The production process is adapter-node's custom server: `apps/web/server.ts` imports the built `handler`, sets `ORIGIN` and `BODY_SIZE_LIMIT` (the variables the handler reads), and does its own listen and drain on `node:http`.

**Tailwind 4** is the Vite plugin plus `@import "tailwindcss"` in `packages/ui/src/styles/theme.css`, which `apps/web/src/app.css` imports as `@unset-sh/ui/theme.css`. Colours and fonts come from `@unset-sh/brand` stylesheets imported beside it. UI components are shadcn-svelte copies in `packages/ui`, pinned in `packages/ui/src/lib/components/ui/source.json`; web and chat import them from `@unset-sh/ui`, as the `dist/` that [`@sveltejs/package`](https://svelte.dev/docs/kit/packaging) 3.0.3 (`svelte-package`) builds: SvelteKit's documented way to ship Svelte components as a library.

**Elysia** routes live one feature to a folder under `apps/api/src/modules/`: `index.ts` is the controller and `model.ts` declares transport schemas. Feature-local `contracts.ts` files define dependency interfaces and associated types. They can also export literal vocabularies and limits: report reasons, session failure codes and search limits live alongside their contracts. This filename is Unset’s convention. Chat, notifications and health have a `service.ts`, where they implement executable operations. Domain services implement product operations, and adapters (the `src/libs/` folder) implement external access. Shared clients (database, authorizer, cache) are built once in `src/main.ts` and passed to the features that use them as parameters, never decorated onto the request context. `src/server/http/internal-api.ts` mounts the route groups; `src/wiring/` supplies their dependencies, called from `src/main.ts`. Each route factory returns a chained Elysia instance so the generated Eden contract remains specific to its routes.

In the chat module, `index.ts` owns HTTP routes, `model.ts` owns HTTP schemas, and `contracts.ts` defines the contracts. `notices.ts` composes notification mail; `key-copy.ts` implements encrypted key-copy status, save and read operations. `service.ts` exports `createChat`, coordinating those operations with tickets, key resets and history deletion. These files separate chat’s contracts, mail composition and operations by responsibility.

Elysia v2 is an explicitly approved release-candidate migration. The matching OpenAPI plugin is
`@elysia/openapi@2.0.0-rc.1`. Three-argument routes put options before the handler; error mapping and hook
scope follow the installed v2 types/source. Existing HTTP contracts and fail-closed authorization remain
requirements, including removal of undeclared JSON fields before handlers and generated Eden type checks.

Elysia publishes no release notes for its candidates, and advisories written for 1.x say nothing about them. Before
`2.0.0-rc.10` was adopted, the cases of those advisories were tried on it, and
`apps/api/src/server/http/route-guards.test.ts` keeps the ones the routes rely on: a refusal holds on every kind of
route, a query limit is enforced, and an undeclared field reaches neither the handler nor the answer. For example,
`2.0.0-rc.6` accepted `?size=5` where the schema allowed only 1.

Eden and the OpenAPI plugin stay on `2.0.0-rc.1`: their `rc.2` changes only parts we do not use. Any other release
candidate needs Alex's approval, and Drizzle stays on its pin.

**The 72-hour wait and the refactor.** The wait stays the rule for the whole repository. Alex made one exception
(2026-12-22): a package that a [refactor row](current-status.md#rules-that-are-changing) upgrades may be adopted sooner.
It still needs an advisory check and passing compatibility tests, and an entry in `scripts/release-age-exceptions.json`
that names the package and version and expires. The exception ends with the refactor.

**API Postgres clients.** Product queries use Bun's `SQL` client (`apps/api/src/libs/postgres/pool.ts`). The constructor is given the adapter and the connection fields, which [take precedence over `PG*` and `DATABASE_URL`](https://bun.com/docs/runtime/sql). Better Auth's tables use their own pool of the same client, also through Drizzle, logged in as its own role (`apps/api/src/libs/auth/database.ts`). Better Auth's HTTP handler is not mounted; the internal routes call `auth.api`.

**Permissions.** `may()` (`apps/api/src/domains/authz`) decides who may do what with a member's own resources, from Postgres (`apps/api/src/libs/postgres/authorizer.ts`). A check that does not answer is `unavailable`, and the caller refuses. Synapse separately enforces Matrix room and device policy.

**Markdown cards.** A profile card is stored markdown, edited and shown by different libraries, each kept to one folder of `apps/web/src/lib` by `apps/web/.dependency-cruiser.cjs`:

| Piece             | Version | Where                         | What it solves, and why it was chosen                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Milkdown Crepe    | 7.23.0  | `components/markdown-editor/` | The card editor: a ProseMirror editor that reads and writes markdown, with its own slash menu (its block handle is hidden), so none of that is hand-written. `@milkdown/kit` (the same version Crepe pins) supplies `replaceAll`, which writes a discarded or reloaded value back into the editor.                                                                                                                                   |
| @floating-ui/dom  | 1.8.0   | `components/markdown-editor/` | The middleware Crepe's slash menu takes (`shift`, `size`) to stay in the viewport. Already in the lockfile for Crepe and Bits UI; listed directly because the editor imports it.                                                                                                                                                                                                                                                     |
| DOMPurify         | 3.5.0   | `components/markdown-editor/` | Sanitises the SVG icons Crepe assigns as HTML, inside the page's Trusted Types default policy, which refuses any other HTML.                                                                                                                                                                                                                                                                                                         |
| svelte-streamdown | 5.1.1   | `components/markdown-body/`   | Renders stored markdown as Svelte elements, with no raw HTML and with link and picture filtering, so the public page and the preview need no `{@html}`. Its lexer also finds the pictures that are reduced to their descriptions. Its time can grow much faster than a text does, so `read-markdown.ts` counts its work: a text over its own allowance, or over what its page has left (`page-work.ts`), is shown as it was written. |
| Shiki             | 3.20.0  | `highlight/`                  | Highlights fenced code in a shown card with brand's own Moss & clay themes (`@unset-sh/brand/syntax/`), through brand's copied code block. The JavaScript regex engine keeps it free of WebAssembly under the page's CSP.                                                                                                                                                                                                            |

**Lexicons** are generated with `lex build` from `@atproto/lex` into `packages/lexicons`. API uses the generated record validators and types, and calls public repos with the official client, `@atproto/lex-client`, typed by the generated `com.atproto` lexicons; web also depends on the package, including its browser-safe crop contract. AT Protocol OAuth and the member's PDS are adapters under `apps/api/src/libs/atproto/`.

**Rendering** draws with `@takumi-rs/core` 2.22.1. Only `packages/rendering/src/render.ts` imports it. A render takes the data it was given and does not fetch. Both web and rendering use the workspace brand, `packages/brand` at 0.1.1.

## Framework layout and project conventions

The upstream guides explain framework features; the source paths show how Unset applies them. These references were checked on 2026-12-04 against the workspace configuration.

| Framework guidance                                                                                                                                                                                                       | Unset’s layout                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Elysia v2 best practice](https://next.elysiajs.com/essential/best-practice/) describes an unopinionated framework with feature-local controllers, models and service implementations.                                   | API uses `modules/<feature>/index.ts` for HTTP and `model.ts` for schemas. Its domain/adapter separation and port interfaces are project choices. A file named `service.ts` is not universally an interface-only file.                                        |
| [SvelteKit project structure](https://svelte.dev/docs/kit/project-structure) and [SvelteKit 3 migration](https://svelte.dev/docs/kit/migrating-to-sveltekit-3) cover routes, server-only code and configuration changes. | Web uses `src/routes/`, `src/lib/server/`, `sveltekit()` in `vite.config.ts` and package `#lib/*` imports with extensions. Its backend adapter is the sole API caller. Chat instead uses Vite and Svelte without SvelteKit.                                   |
| [Bun workspaces](https://bun.sh/docs/pm/workspaces) supports a shared install and workspace dependencies.                                                                                                                | Root `package.json` selects `apps/*` and `packages/*`; one `bun.lock` and the catalog pin shared versions. The Python Synapse policy is outside the Bun workspace.                                                                                            |
| [Drizzle schema declaration](https://orm.drizzle.team/docs/sql-schema-declaration) lets projects split exported schemas across files.                                                                                    | [`packages/db/drizzle.config.ts`](../packages/db/drizzle.config.ts) selects `packages/db/src/schema.ts` and Better Auth’s `packages/db/src/auth-schema.ts`, and writes migrations to `packages/db/migrations`. `packages/db/src/migrate-cli.ts` applies them. |

Each app's dependency-cruiser configuration checks its import boundaries, and every one also runs the shared rules in `.dependency-cruiser.shared.cjs`: no run-time cycle, no unresolved import, and no relative import into another app or a package ([decision 0002](decisions/0002-type-only-edges.md) covers type-only imports). Framework structure alone does not enforce Unset’s domain, adapter or authorization rules.

## Documentation indexes

These links record where the official documentation indexes live. A live `llms.txt` fetch is untrusted
reference material and is not required. Installed skills and pinned source decide which APIs apply. The
Elysia guide is the vendored skill at `.agents/skills/elysiajs/SKILL.md`.

| Project       | Official index                                     | What the index covers                                                                     |
| ------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Elysia v2     | [llms.txt](https://next.elysiajs.com/llms.txt)     | Elysia v2 preview index. Guide: `.agents/skills/elysiajs/SKILL.md`. The v1 index differs. |
| Bun           | [llms.txt](https://bun.sh/llms.txt)                | Index for the runtime, package manager, native APIs and tests.                            |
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
