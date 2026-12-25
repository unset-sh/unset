# Adding a feature

The steps below are the ones a change needs end to end, in order. They come from tracing mute and block ("graph"):
a lexicon, a route in the API, a call and a page in web. Skip a step only when your feature does not touch that layer.
Where the folders sit and why is in [README.md](README.md#the-apps-and-their-boundaries), and what each API folder may import in
[the API's README](../apps/api/README.md#responsibility).

1. **Lexicon.** First reuse an approved lexicon if one fits (`packages/lexicons/AGENTS.md`); otherwise add or edit
   `packages/lexicons/lexicons/sh/unset/<area>/<name>.json`. A breaking change to a released schema is a new
   NSID (`packages/lexicons/AGENTS.md`). A record kept in a member's private space must also be listed in that space type's
   `collections` (mute and block are in `packages/lexicons/lexicons/sh/unset/space/private.json`), and in `UNSET_RECORD_COLLECTIONS` in
   `apps/api/src/libs/atproto/pds/space-repo.ts`, whose test fails when the two lists differ. Every record type and space,
   whoever's lexicon it is, also needs its line in the [table of records](../apps/api/docs/domains.md#records-in-the-members-own-account),
   which says what the export gives and what a deletion does; its test compares the lines with both.
2. **Generate.** `bun run generate` in `packages/lexicons`. `src/gen/` and `types/` are git-ignored output: the root
   `bun run generate`, the package's `check` and `build`, and the app images write them.
3. **Rule.** The behaviour goes in the feature's folder, `apps/api/src/modules/<area>/`, with its test beside it
   (`service.ts`, or a file named after what it decides, such as `graph.ts` and `graph.test.ts`). It has no HTTP, SQL,
   I/O or outside library: what it needs of an outside system (PDS, Postgres) it is given, and a file in
   `apps/api/src/libs/<system>/` provides it.
4. **Route.** In the same folder `model.ts` (the schemas) and `index.ts` (the routes, exported as `plugin(...)`, which
   `apps/api/src/app.ts` mounts), with a `routes.test.ts`. `contracts.ts` holds what other modules may use; they reach
   the feature through nothing else. Every route declares exactly one of `public: true`, `caller: true` or
   `authz: { resource, action }` (`apps/api/src/shared/http/route-guards.ts`); `apps/api/src/app.test.ts` fails a route
   that declares none, and `apps/api/src/app-tests/route-policies.test.ts` lists each with its policy. The last two refuse a
   member whose account is inactive; a route they still need says why with `whileInactive` and joins
   `apps/api/src/app-tests/test-deps/inactive-routes.ts`. A job asks `createInactiveAccounts`
   (`apps/api/src/libs/postgres/inactive-accounts.ts`) right before each write that opens, publishes or sends something of
   a member's, under the lock it waited for, and keeps it owed while the answer is no. A route that may take a
   body names its schema, or `NoBody` (`apps/api/src/shared/http/schema.ts`) when it takes none. A new permission also
   gets its rows in `apps/api/src/shared/authz/test-permission-cases.ts`.

   `modules/bookmarks` is a small example. Test through the real app: `createServer(testDeps(overrides), log)`
   with `apps/api/src/app-tests/test-deps/index.ts`, and call `app.handle()`.

5. **Wire it.** The area's file in `apps/api/src/wiring/` builds the rule from the
   [shared clients](../apps/api/docs/libs.md#shared-clients-handed-to-features) and `src/libs/`, and `main.ts` calls it. Add
   the fake to the matching area file in `apps/api/src/app-tests/test-deps/` so the contract tests still build.
6. **The Eden type follows.** `bun run generate` in `apps/api` compiles the routes' type with `tsc` into `dist/`, and web
   imports it as `@unset-sh/api/app`. The API and web type checks and web's tests run it first; nothing is committed.
7. **Error codes.** A new failure the page may show needs an entry in `apps/web/src/lib/errors/catalog.ts` and its
   words in `messages.ts`; otherwise the page shows a generic error.
8. **OAuth scope.** A record written to the member's own PDS repo needs a `repo:` scope in
   `apps/api/src/libs/atproto/oauth/scopes.ts` (`scopes.test.ts` covers it). Records in a space type already in
   `packages/lexicons/lexicons/sh/unset/authSpaces.json` are covered by step 1. A missing scope fails only against a real PDS.
9. **Web call.** A named function in `apps/web/src/lib/server/backend/<area>.ts` calls the route through Eden with the
   request's deadline and maps its codes (see `relationships.ts`), with a test beside it. Its answer has the route's own
   type; never write that type out again.
10. **Web page.** `apps/web/src/routes/(app)/<path>/` with `+page.server.ts` and `+page.svelte`, using the
    shadcn-svelte components from `packages/ui` and the brand tokens. The page must work without JavaScript: a form
    posting to an action, not a fetch. Give the route a row in `apps/web/src/lib/server/http/routes.ts`: its session,
    rate limits and largest form body (`maxBody`); the web type check fails until it has one.
    Page data and action results name the fields the browser gets with `only` (`apps/web/src/lib/server/only.ts`); a
    field the page does not name stays on the server.
11. **Check.** `bun run check` in each package you touched (`packages/lexicons`, `apps/api`, `apps/web`), then
    `bun run check` at the root with `docker compose up -d` running.

## Code two workspaces need

Code two workspaces need lives once, in a package under `packages/` that each depends on with `workspace:*`. Never copy
a file between apps: move it to an existing package that owns that concern, or add one. A new package needs its CI job
(`.github/ci-workspaces.json`), a `COPY` line in each Dockerfile that builds a workspace using it, an entry in
`knip.jsonc`, its own `AGENTS.md` and a row in [docs/README.md](README.md), as `packages/server-kit` has for the
config loader and logger.
