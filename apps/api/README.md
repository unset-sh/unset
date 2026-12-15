# server

Unset's product server: domain rules, the internal API, database migrations and the server image. This folder is
`apps/api` in [unset-sh/unset](https://github.com/unset-sh/unset).

Web is the only caller, on the private network. What each operation does is in
[docs/README.md](../../docs/README.md).

## Responsibility

The server is the product's operations, shared by web and future clients. Private implementations stay behind
ports. `src/main.ts` is the composition root: it calls each area's wiring in `src/wiring/` in dependency order, and
hands what they built to the server. The graph worker (`src/graph-worker.ts`) builds its graph and page moves from the
same wiring.

| Layer              | Folders | Holds                                                                        |
| ------------------ | ------- | ---------------------------------------------------------------------------- |
| `src/domains/`     | 16      | Product rules, no I/O                                                        |
| `src/modules/`     | 27      | HTTP routes (`index.ts`), their schemas (`model.ts`) and contracts           |
| `src/adapters/`    | 23      | Vendor SDKs, Postgres, Valkey, the PDS and other outside systems             |
| `src/server/http/` |         | The HTTP shell: the Elysia app, its listeners, schemas and problem documents |
| `src/server/jobs/` |         | The background jobs' loops: graph, page sync, plugin worker and cleanup      |
| `src/wiring/`      |         | One `wire<Area>` per area: stores, images, uploads, pages, graph, chat, ...  |

| Belongs here                                                    | Boundary                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| Product domains and operations, including identity and profiles | Product concepts, authorization and observable results   |
| The internal service contract and its drift checks              | Operations web can call; web does not import this folder |
| AT Protocol, Postgres, OpenFGA and other server adapters        | Technology details behind domain-owned ports             |
| Process entry, database migrations and the server image         | Explicit composition, separate roles and credentials     |

Product queries use Bun's `SQL` client. Better Auth's tables use a separate `pg` pool through Drizzle, as the role
`backend_auth`. Who may do what goes through `@unset-sh/authz` (`may()`). Protocol records are validated with
`@unset-sh/lexicons`.

HTTP routes live in `src/modules/<feature>/`: `index.ts` is the Elysia controller, `model.ts` its schemas,
`service.ts` the port it calls. `src/server/http/internal-api.ts` mounts them. The route schemas are the contract;
the official OpenAPI plugin serves them at `/openapi/json`, with an interactive reference at `/openapi`.
Web imports the generated, uncommitted `internal/app.d.ts` as `@unset-sh/api/app`, types only. Naming, status codes and the
Better Auth wrappers are in [docs/api-conventions.md](docs/api-conventions.md).

Open `/openapi` on the API's configured address: for example, `http://127.0.0.1:8080/openapi` when the API runs
locally with plain HTTP on port 8080. Mutual-TLS environments require the same client certificate as other
internal requests. These routes are not exposed through web or the health probe. The JSON describes the running
API version; no OpenAPI file is committed. Export `/openapi/json` when a consumer needs a saved document.

The integration uses [Elysia's official plugin](https://next.elysiajs.com/patterns/openapi),
`@elysia/openapi` 2.0.0-rc.1, with Elysia 2.0.0-rc.6.
Scalar's browser bundle is pinned to 1.82.0 and loaded from its CDN; the interactive page needs access to that CDN,
while the JSON endpoint does not. One documented correction remains in `src/server/http/openapi.ts`: this plugin
version labels object responses as JSON, so we relabel problem schemas as `application/problem+json` to match
the API. Route coverage, response schemas and content types are checked against the live JSON endpoint.

Module layout and boundaries:

- `src/modules/<feature>/` holds `index.ts` (controller), `model.ts` (HTTP validation schemas), `service.ts`
  (framework-free operations, when needed) and `contracts.ts` (literal values, limits and what other modules may use).
  Chat and notifications have `service.ts` implementations; notifications keeps its contracts beside its operations.
- Product rules live in `src/domains/`. SDKs live in `src/adapters/`, the only folder that imports outside libraries
  (Elysia in controllers and server files excepted). `src/main.ts` wires dependencies.
- One module reaches another only through that module's `contracts.ts` (`bun run boundaries` refuses anything else).
  HTTP schemas two modules share live in `src/server/`. An adapter reaches a module only through its `contracts.ts`,
  and `src/server/` reaches adapters only from the shared runtime pieces the boundaries rule `server-imports` names.
- A domain does no I/O: `ast-grep` (`scripts/scan`) refuses `fetch` and Bun's file, process, network and database calls
  there. Pure built-ins (`Bun.sleep`, `CryptoHasher`, `markdown`) stay allowed.
- Each group `.use()`s the `authz` plugin (`src/server/http/route-guards.ts`), and every route declares one of its macros:
  `public: true`, `caller: true` (a session) or `authz: { resource, action }` (a session the authorizer allows). The
  handler then receives `session`. The plugin worker's routes use `workerAuthz`'s `worker: true` (its session token, no
  member).
- Which skills and tools fit each kind of API change: [docs/skills-and-tools.md](docs/skills-and-tools.md).

## Working here

From the repository root, `bun install`. Then, in this folder:

```sh
bun run check     # generate Eden types, type check, dependency-cruiser boundaries, bun test
bun run app-types # write internal/app.d.ts (not committed), web's Eden type
bun run migrate   # apply the migrations as migrator (Drizzle's migrate(), under our lock and checks)
bun run db:generate --name <what> # write the migration for a Drizzle schema change (Drizzle Kit)
bun run auth:generate # rewrite src/adapters/auth/schema.ts with Better Auth's CLI; auth:check verifies it
```

Postgres tests need a server and fail without one. From the repository root, `docker compose up -d`, then
`PGHOST=127.0.0.1`, `PGUSER=postgres` and `PGPASSWORD=local-only`.
The picture draft tests (`src/adapters/valkey/`) need the same compose file's Valkey:
`VALKEY_URL=redis://127.0.0.1:6379` and `VALKEY_PASSWORD=local-only-valkey-password-for-tests`.

`POST /me/images` takes a picture of up to 30 MB, the one route allowed past the 32 KiB body cap
(`src/server/http/serve.ts`). It sends the picture to `apps/image-worker` and keeps the WebP as a draft in Valkey for a
day. A save that names a draft in a card's content (`{draft, alt, crop?}`) sends its file to the member's PDS and
creates its library image (sh.unset.embed.image) in the same commit as the card. Uploads stay off unless `IMAGE_WORKER_URL` and `VALKEY_URL` are both set, and only local and test origins take
them until pictures are checked. Outside `dev` the worker is reached over mutual TLS (`IMAGE_WORKER_CA` with the
API's `INTERNAL_TLS_CERT`) and Valkey needs `VALKEY_PASSWORD`.

`GET /users/:actor/images/:rkey/:cid` answers anyone a library image's file, by the address a card's image use names
(the owner's DID, the record key and the record's CID). It reads the record at that version and its file from the
owner's PDS, and answers only a WebP of at most 1,500,000 bytes whose bytes match the blob's CID, so the answer never
changes for that address. Web serves it to browsers at `/images/<did>/<rkey>/<cid>`.

`bun run picture:proxy` starts the picture proxy (`src/picture-proxy.ts`, config `pictureProxyConfig`), a separate
process from this image. Unset rewrites a picture another site serves into a link it signs with `PICTURE_PROXY_KEY`
(`src/domains/picture-proxy/link.ts`): `/_picture/<payload>/<signature>` on web's origin, which the edge routes to the
proxy. The proxy fetches the source through the egress guard (https to public addresses only, checked after DNS and
at each of at most three redirects, 10 MB and 10 s by default, picture media types only), has the image worker
re-encode it to a WebP without metadata (512 px for `thumb`, 2560 px for `full`) and answers it with no cookies,
script or sniffing. A kept link's picture is stored in RustFS (`PICTURE_CACHE_URL` and the `picture-cache-writer`
key); an expiring link's is never stored and the browser keeps it privately for an hour. It holds no database role,
session or member key.

The image is built from the repository root: `docker build -f apps/api/Dockerfile .`.

Read [CLAUDE.md](CLAUDE.md) before changing a boundary. The root [README](../../README.md) lists the rest of the
workspace.

## Licence

Copyright (c) 2026 Alex (Undefined6799). First-party work is [AGPL-3.0-only](../../LICENSE). Outside code
contributions are not accepted for now. Third-party work keeps its own licence.
