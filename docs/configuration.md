# Settings the apps read

Each process reads its settings from the environment when it starts and stops if one is missing or invalid. The
authority is the app's `src/config.ts` (web: `src/env.ts`, see `apps/web/docs/site/running.md`). A setting marked
secret is read from the file named by `<NAME>_FILE`, not from `<NAME>`; a bad file is reported under `<NAME>`
(`packages/server-kit/src/load.ts`). Every app also warns, at start, about `UNSET_*` variables its config does not read.

Every app's full variable list, with required, default and accepted values, is generated from its config into [docs/env](env/) (`bun scripts/env-tables.ts`; `--check` runs in `bun run check`).

These are the settings that nothing else documents. Ranges are in `config.ts`. They cover today's processes;
[rules that are changing](current-status.md#rules-that-are-changing) says when one goes.

| Setting                                                | App                                       | Default               | What it does                                                                      |
| ------------------------------------------------------ | ----------------------------------------- | --------------------- | --------------------------------------------------------------------------------- |
| `PROBE_PORT`                                           | api, chat-door, image-worker              | 8081, 8092, 8091      | The health listener                                                               |
| `PG_AUTH_USER`                                         | api                                       | `backend_auth`        | Postgres role for Better Auth's tables                                            |
| `PG_AUTH_POOL_MAX`                                     | api                                       | 5                     | Connections for that role                                                         |
| `LOCK_POOL_MAX`                                        | api                                       | 4                     | Connections for OAuth locks and a few others (`create.ts`)                        |
| `MAIL_SMTP_URL`, `MAIL_FROM`                           | api                                       | none                  | Both or neither. With neither, no mail is sent                                    |
| `IDENTITY_CACHE_TTL_S`                                 | api                                       | 300                   | How old a DID document or handle may be, below the ten minutes OAuth recommends   |
| `IDENTITY_ABSENT_TTL_S`                                | api                                       | 60                    | How long "no such account or handle" is remembered                                |
| `IDENTITY_CACHE_MAX`                                   | api                                       | 10000                 | Entries in each in-process identity cache, for members and for everyone else each |
| `IDENTITY_DNS_TIMEOUT_MS`, `IDENTITY_HTTP_TIMEOUT_MS`  | api                                       | 3000, 5000            | Handle and DID lookups                                                            |
| `IMAGE_WORKER_TIMEOUT_MS`                              | api                                       | 30000                 | One conversion by the image worker                                                |
| `CHAT_PAGE_DIR`                                        | chat-door                                 | `/app/apps/chat/dist` | The built chat page. In production it must hold `index.html`                      |
| `TAP_ADMIN_PASSWORD`                                   | indexer, api                              | none                  | Secret, 64 hex characters. Tap's admin password. The indexer needs it             |
| `TAP_URL`, `PG_INDEXER_PASSWORD`                       | api                                       | none                  | With the one above, the API reads Tap's channel. Refused at start for now         |
| `LISTEN_PORT`                                          | plugin-runner                             | 8080                  | Where the API reaches the runner                                                  |
| `FGA_URL`, `FGA_STORE_ID`, `FGA_KEY` or `FGA_KEY_FILE` | `bun run write-model` in `packages/authz` | none                  | The store to write the model to (see `packages/authz/AGENTS.md`)                  |

There is no `.env.example`. `deploy/environments/staging/staging.env.example` lists only the image digests.
