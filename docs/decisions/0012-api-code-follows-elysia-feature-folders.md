# 0012. API code follows Elysia's feature folders

Status: proposed. Date: 2026-12-15.

## Context

Elysia is the API framework in our stack. When a project has no structure of its own, Elysia's best-practice guide
recommends one folder per feature under src/modules/, with index.ts as the controller, service.ts for the logic and
model.ts for request and response shapes, beside a src/utils/ folder. Following that keeps the codebase predictable:
anyone can guess where a route, a rule or a shape lives, and one feature lives in one place. Elysia's example app keeps
clients for outside services in src/libs/, so "lib" means a client for an outside system, never pure code. Elysia's
guide on extending context says to put a value on the request context only when it belongs to the request or response,
or is shared mutable state, and otherwise to define it separately. Its plugins can be functions that take settings and
return an Elysia instance. One place that builds every client and passes each feature what it needs means each client is
built once, setup lives in one file, and a test can give a feature fake clients and call it with app.handle() without
starting any outside service.

## Decision

We will put each API feature in its own folder under src/modules/, with index.ts for routes and permission checks,
service.ts for the feature's rules (no HTTP, no SQL, no outside libraries), model.ts for request and response shapes,
and tests beside them. A "module" means this folder.

We will put clients for outside systems (PDS, Postgres, Valkey, OpenFGA, mail) in src/libs/ inside the API app, pure
helpers that only the API uses in src/utils/, and code that more than one app needs in packages/. The docs will explain
that libs holds the adapters in ports-and-adapters terms, a word Elysia itself doesn't use.

We will make main.ts the composition root. It builds every client once, passes the clients each feature needs to that
feature's plugin(clients) function, starts the server, and exports the app's type for web's Eden client. There is no
separate wiring folder. Tests build a feature with fake clients and call it with app.handle().

Features don't import each other. Rules more than one feature needs go in src/shared/, or in a package when another app
needs them too.

## Exceptions

A very small feature can start with index.ts alone. A feature that needs more than one rules file splits it inside its
own folder.

## Consequences

Adding a feature touches one folder and one line in main.ts, clients are built once, and tests need no outside services.
Code that crosses features has to go through shared/, utils/ or a lib, which takes some thought. main.ts grows with each
feature, but it holds only setup.

## Alternatives considered

Separate folders for routes, domain rules and adapters, with ports between them: rejected, not Elysia's way and harder
to follow. Each client as a named Elysia plugin that features .use(), or clients put on the context with decorate:
rejected, it hides where a client comes from and makes fakes harder, and Elysia's guide advises defining a value
separately unless it belongs to the request. A lib folder for pure code: rejected, Elysia's guide uses utils for
helpers, and its example app uses libs for outside clients.

## Sources

- Elysia, [Best practice](https://elysiajs.com/essential/best-practice): feature folders with index.ts, service.ts and
  model.ts, and utils/.
- Elysia, [Extends context](https://elysiajs.com/patterns/extends-context): when to use decorate, state and derive, and
  to define values separately otherwise.
- Elysia, [Plugin](https://elysiajs.com/essential/plugin): a plugin as a function that takes settings.
- Elysia, [Unit test](https://elysiajs.com/patterns/unit-test): testing with app.handle().
- Elysia, [Eden installation](https://elysiajs.com/eden/installation): export type App = typeof app.
