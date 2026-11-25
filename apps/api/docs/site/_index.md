---
title: "Server"
description: "The unset.sh server: product operations, domain rules, the internal API and server integrations."
type: docs
cascade:
  type: docs
menus:
  main:
    weight: 110
params:
  doc_kind: overview
---

`apps/server` in [unset-sh/unset](https://github.com/unset-sh/unset) is the product's server, shared by the web app
and future clients. It holds the domain rules, the internal API, AT Protocol sign-in, database migrations and the
server image.

The running API serves health, sign-in, the caller's session and the caller's profile. Web is the only caller.
Paths, status codes and the way each route wraps Better Auth are in
[How the server's routes answer](https://github.com/unset-sh/unset/blob/staging/apps/server/docs/api-conventions.md).

Further operations still move across from [Undefined6799/unset](https://github.com/Undefined6799/unset), which stays
read-only.

## How it is shaped

`src/main.ts` builds each dependency once and passes it in. Domain code depends on ports it defines. Postgres,
OpenFGA, Better Auth and AT Protocol stay in `src/adapters/`.

HTTP is Elysia, one feature to a folder under `src/modules/`: the controller, its schemas, and the port it calls.
`src/server/internal-api.ts` mounts those groups. A refusal is a problem document on every route, including a body
that fails its schema and a path that matches nothing.

Product queries use Bun's SQL client, with the connection given in code. Better Auth's tables use a separate
Postgres role and a `pg` pool through Drizzle. Every authorization check goes through `may()` in `@unset-sh/access`,
and a check that does not answer is refused.

## Contracts and consumers

`apps/web` calls the internal operations and does not import this folder. The contract is the route schemas.
`api/internal/openapi.yaml` and `api/internal/app.d.ts` are generated from them, and the check fails when they
drift. The server validates `sh.unset.*` records with `@unset-sh/lexicons`.

[Deployment](https://github.com/unset-sh/deployment) runs the released images. This folder defines its migrations
and builds its image. [PDS](https://github.com/unset-sh/pds) owns the PDS packaging; this server owns the
integration with a member's PDS.

The [folder README](https://github.com/unset-sh/unset/blob/staging/apps/server/README.md) has the commands. This
section is `apps/server/docs/site/` in unset-sh/unset; edit it there.
