# Built-in APIs

These are published Bun APIs. Use one only when the task is about that API. A documented API is not a reason to replace an adapter this repository already has.

| API          | Official page                              | In this repository                                                                                                                                                  |
| ------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Bun.sql`    | <https://bun.com/docs/runtime/sql>         | Product queries. `apps/api/src/adapters/postgres/pool.ts` passes the adapter and connection fields, which take precedence over `PG*` and `DATABASE_URL`.            |
| `pg`         | Node Postgres, not a Bun API               | Better Auth's tables, through its own Drizzle pool in `apps/api/src/adapters/auth/database.ts`.                                                                     |
| `Bun.serve`  | <https://bun.com/docs/runtime/http/server> | Not the product listener. The API is Elysia, which Bun documents at <https://bun.com/docs/guides/ecosystem/elysia>. The web process is adapter-node on `node:http`. |
| `Bun.s3`     | <https://bun.com/docs/runtime/s3>          | Not the product object store. Storage goes through the object-store port and its S3 adapter.                                                                        |
| `Bun.redis`  | <https://bun.com/docs/runtime/redis>       | Not the cache. The cache is Valkey, behind its own port.                                                                                                            |
| `bun:sqlite` | <https://bun.com/docs/runtime/sqlite>      | Not a product database. Postgres is the database.                                                                                                                   |
| `bun:test`   | <https://bun.com/docs/test/writing-tests>  | Product tests. Web tests stay on Vitest.                                                                                                                            |

`Bun.file`, `Bun.write`, and `Bun.$` are available for local tooling. Do not use them to read or write secrets, credentials, or production data. A shell started with `Bun.$` has the same limits as any other shell command.
