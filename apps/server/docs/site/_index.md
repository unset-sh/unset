---
title: "Backend"
description: "The unset.sh backend: product operations, domain rules, published service contracts and server integrations."
type: docs
cascade:
  type: docs
menus:
  main:
    weight: 110
params:
  doc_kind: overview
---

The server is the product's server implementation, shared by the web app and future mobile clients. It holds
product domains and operations, the internal API web calls, AT Protocol, database and authorization adapters,
process entry points, database migrations and the server image build. It lives in `apps/server` of the
[unset monorepo](https://github.com/unset-sh/unset), on Bun and Elysia.

**Status: first slice.** Sign-in with an AT Protocol account through Better Auth, the member's own
`sh.unset.actor.profile`, sign-out, and authorization through OpenFGA, with tests against a real Postgres and OpenFGA and
an internal API contract with a drift check. More of [Undefined6799/unset](https://github.com/Undefined6799/unset)
moves in step by step.

## How it is shaped

- Product rules live in domains and depend only on ports they define. Technology details, such as the Postgres or
  OpenFGA adapter, stay behind those ports and are wired explicitly.
- Each route group is a feature module: its controller, its schemas and the ports its service needs.
- Rebuildable projections stay separate from authoritative decisions such as moderation and account state.
- Privileged processes keep their own roles and credentials, even when they share the repository.
- Messaging server integrations live here; messaging screens and device-side encryption live in the clients.

## Contracts and consumers

The [web app](https://github.com/unset-sh/unset/tree/staging/apps/web) and future mobile clients call supported operations and never import the server's code.
Each public operation is defined from a real use case: inputs, results, authorisation, errors, compatibility and
retry behaviour. The `sh.unset.*` protocol definitions are edited in
[`packages/lexicons`](https://github.com/unset-sh/unset/tree/staging/packages/lexicons).

[Deployment](https://github.com/unset-sh/deployment) runs the released images; the server defines its own
migrations and builds its own image. [PDS](https://github.com/unset-sh/pds) owns the PDS packaging; the server owns
the integration with it.

The source is `apps/server/docs/site/` in [unset-sh/unset](https://github.com/unset-sh/unset); edit it there.
