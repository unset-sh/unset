# Unset

Unset is the product in this repository: a web process, a server process, and the packages they share. A person only talks to the web process. The server talks to Postgres, OpenFGA, and AT Protocol.

```mermaid
flowchart LR
  person[Person] --> web[Web]
  web --> server[Server]
  server --> postgres[Postgres]
  server --> openfga[OpenFGA]
  server --> plc[PLC and DNS]
  server --> pds[Member PDS]
```

**Web** (`apps/web`) is SvelteKit 3 on Bun, with Svelte 5 and Tailwind 4. Screens use shadcn-svelte, styled from `packages/brand`. Web keeps the session cookie and calls the server with Eden Treaty.

**API** (`apps/api`) is Elysia 1.4. `src/main.ts` builds each dependency once and hands it to the routes. Sign-in is a Better Auth session plus an AT Protocol OAuth grant. Better Auth stores that session in Postgres through Drizzle on its own `pg` pool. Product queries use Drizzle on Bun's SQL client. Who may do what goes through `may()` in `packages/authz`. Record shapes are the schemas in `packages/lex`, and `lex` generates the types.

## Where the files are

```text
apps/web/src
  routes/            one screen or endpoint
  lib/               code the browser may run
  lib/server/        code that stays on the web server
  lib/components/    shared UI

apps/api/src
  modules/           HTTP: controller, schema, port
  domains/           product rules, no framework
  adapters/          one folder per outside system
  server/            mounts the modules, shared HTTP hooks
  main.ts            composition root

packages
  lexicons/          sh.unset.* schemas and generated types
  access/            OpenFGA model and may()
  brand/             colours, type, fonts, mark
  rendering/         preview images from supplied data
```

| Folder                               | Job                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/src/routes/<feature>/`     | The page. Decodes the form and presents the result.                                                                            |
| `apps/web/src/lib/`                  | Shared browser code: `components/`, `errors/`, `shell/` and `theme.ts`. The shadcn-svelte components come from `@unset-sh/ui`. |
| `apps/web/src/lib/server/<feature>/` | Web-server code for that feature. Never imported by a page. Sign-in is `lib/server/sign-in/`.                                  |
| `apps/web/src/lib/server/backend/`   | The accounts adapter: capability modules share one Eden client and response helpers. The only web code that calls the server.  |
| `apps/api/src/modules/<feature>/`    | `index.ts` the Elysia route, `model.ts` the schema, `service.ts` the port. No business rule here.                              |
| `apps/api/src/domains/<feature>/`    | The rule. Profile checks a display name here. It does not import Elysia or a database.                                         |
| `apps/api/src/adapters/atproto/`     | OAuth, handle and DID resolution, and reads and writes on the member's PDS.                                                    |
| `apps/api/src/adapters/auth/`        | Better Auth and its `pg` pool.                                                                                                 |
| `apps/api/src/adapters/postgres/`    | Product SQL, migrations, and the Bun SQL pool.                                                                                 |
| `packages/authz/src/openfga/`        | Turns `may()` into an OpenFGA check.                                                                                           |
| `lexicons/`                          | The JSON schemas. `bun run generate` writes `src/generated/`.                                                                  |
| `packages/authz/model/`              | The OpenFGA model. Apps call `may()`, not the SDK.                                                                             |

## How a feature is wired

Changing the display name is the path a new feature follows. The browser posts the form. The web server does not decide the rule and does not touch the PDS.

```mermaid
flowchart TD
  page["routes/(app)/settings/profile/+page.server.ts"]
  eden["lib/server/backend/accounts.ts → profile.ts"]
  route["modules/profile"]
  rule["domains/profile"]
  authz["packages/authz may()"]
  pds["adapters/atproto/pds"]
  page --> eden --> route --> authz
  route --> rule --> pds
```

`routes/(app)/settings/profile/+page.server.ts` reads the form and calls the accounts port. `lib/server/backend/accounts.ts` composes that adapter; its `profile.ts` sends the edit to `PATCH /me/profile` with Eden. `modules/profile` checks the session, asks `may()` if this member can update their own profile, then calls the domain. `domains/profile` checks the name and builds the new `sh.unset.actor.profile` record. When the record has no generated avatar yet, the domain first has `adapters/avatar/draw.ts` draw it and `adapters/atproto/pds/blob-upload.ts` upload its four PNGs to the member's PDS, and the record names them; if that fails, the edit is saved without them. `adapters/atproto/pds/profile-store.ts` writes that record to the member's PDS, collection `sh.unset.actor.profile`, key `self`.

The backend adapter's `client.ts` owns the shared Eden client and fetch setup for the capability modules composed by `accounts.ts`: session, notifications, search, pictures, cards, profile, relationships, chat and security. `responses.ts` holds their shared refusal and error helpers; each capability owns its calls and problem-code mappings.

A new feature adds the same folders, named for the concept:

1. The screen in `apps/web/src/routes/<feature>/`.
2. Browser-only helpers in `apps/web/src/lib/<feature>/`, when the page must run code before it posts.
3. The call to the server in the matching capability module under `apps/web/src/lib/server/backend/`.
4. The route in `apps/api/src/modules/<feature>/`.
5. The rule in `apps/api/src/domains/<feature>/`.
6. A new outside system only if one is needed, as `apps/api/src/adapters/<system>/`.
7. A new record shape in `lexicons/sh/unset/<name>.json`, then `bun run generate` in that package.

`src/main.ts` is where the server constructs the domain and passes it into the module. A feature folder does not construct its own database or its own PDS client.

## Versions

| Piece       | Version                              | Docs                                                                                      |
| ----------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| Bun         | 1.4.5                                | [Workspaces](https://bun.com/docs/pm/workspaces), [SQL](https://bun.com/docs/runtime/sql) |
| SvelteKit   | 3.2.0                                | [Migrating to SvelteKit 3](https://svelte.dev/docs/kit/migrating-to-sveltekit-3)          |
| Elysia      | 1.4.32                               | [Feature layout](https://elysiajs.com/essential/best-practice.html)                       |
| Eden        | 1.4.10                               | Type generated from the server routes                                                     |
| Drizzle     | 0.45.4                               | [Bun SQL](https://orm.drizzle.team/docs/get-started/bun-sql-new)                          |
| Better Auth | 1.7.25                               | [Sessions](https://better-auth.com/docs/concepts/session-management)                      |
| OpenFGA     | server 1.23.0, SDK 0.9.8             | Model in `packages/authz/model`                                                           |
| AT Protocol | `@atproto/*` as pinned on the server | [AT Protocol](https://atproto.com)                                                        |

## Run the checks

From the repository root, after `bun install` and `docker compose up -d`:

```sh
bun run check
```
