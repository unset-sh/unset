# 0012. API code follows Elysia's feature folders

Status: proposed. Date: 2026-12-15, corrected 2026-12-22.

## Context

Elysia is the API framework in our stack. When a project has no structure of its own, Elysia's best-practice guide
recommends one folder per feature under src/modules/, with index.ts as the controller, service.ts for the logic and
model.ts for request and response shapes, beside a src/utils/ folder. Following that keeps the codebase predictable:
anyone can guess where a route, a rule or a shape lives, and one feature lives in one place. Elysia's example app keeps
clients for outside services in src/libs/, so "lib" means a client for an outside system, never pure code. An Elysia
plugin is itself an Elysia instance, so an app is composed by using plugins, and Eden reads the client's types from the
composed app. The API's present split into domains, wiring and server folders spreads one feature over several places
and needs a contract at each step, most of them with one implementation.

## Decision

We will compose the API from native Elysia plugins, one per feature. `app.ts` composes them and exports the app's type,
from which web's Eden client infers its calls. `main.ts` starts the shared infrastructure once (clients, listeners,
jobs), passes it in, and drains it on shutdown.

We will have 16 modules in src/modules/: account, agents, bookmarks, chat, communities, graph, image, notifications,
page, plugins, preferences, profile, reports, search, security and session. Each owns its routes and permission checks
(`index.ts`), its rules (`service.ts`) and its shapes (`model.ts`), with tests beside them. Substantial rules get
focused sibling files; `events.ts`, `jobs.ts` and `contracts.ts` are added only when needed.

We will put clients for outside systems in src/libs/, pure helpers only the API uses in src/utils/, the few concerns
several features share (HTTP guards, ingestion, document editing, text safety, logging, permission outcomes) in
src/shared/, and code more than one app needs in packages/.

We will write a contract only at a genuine boundary, such as an outside system or a second real implementation. We will
not add a generic repository layer, a dependency-injection framework or a global registry of clients.

We will remove the wiring/, domains/ and server/ folders as their code moves into a module, libs/ or shared/. Moves
change no behaviour. `packages/authz`, `may()` and the `authz` route macro keep their names.

Features don't import each other. What two of them need goes to src/shared/ or a package.

## Exceptions

A very small feature can start with index.ts alone. Chat's own files stay where they are until chat is released
for change; when code they import moves, only their import paths change.

## Consequences

A feature is one folder and one line in app.ts, and tests call it with app.handle(). Code that crosses features takes
some thought. The move touches most API files, so it happens in move-only batches that compare routes, builds and
imports after each one. Today's layout stays the rule until then
([what changes, and when](../current-status.md#rules-that-are-changing)).

## Alternatives considered

Separate folders for routes, domain rules and adapters, with ports between them: rejected, not Elysia's way and harder
to follow. Clients put on the context with decorate: rejected, it hides where a client comes from, and Elysia's guide
advises defining a value separately unless it belongs to the request. A lib folder for pure code: rejected, Elysia's
guide uses utils for helpers, and its example app uses libs for outside clients.

## Sources

- Elysia, [Best practice](https://elysiajs.com/essential/best-practice): feature folders with index.ts, service.ts and
  model.ts, and utils/.
- Elysia, [Extends context](https://elysiajs.com/patterns/extends-context): when to use decorate, state and derive, and
  to define values separately otherwise.
- Elysia, [Plugin](https://elysiajs.com/essential/plugin): an instance used by another, and a plugin as a function that
  takes settings.
- Elysia, [Unit test](https://elysiajs.com/patterns/unit-test): testing with app.handle().
- Elysia, [Eden installation](https://elysiajs.com/eden/installation): export type App = typeof app.
