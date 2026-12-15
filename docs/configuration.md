# Settings the apps read

Each process reads its settings from the environment when it starts and stops if one is missing or invalid. The
authority is the app's `src/config.ts` (web: `src/env.ts`, see `apps/web/docs/site/running.md`). A setting marked
secret is read from the file named by `<NAME>_FILE`, not from `<NAME>` (`packages/server-kit/src/load.ts`); web
reports a bad secret file under `<NAME>_FILE`. Every app but web also warns, at start, about `UNSET_*` variables its
config does not read.

Every app's full variable list, with required, default and accepted values, is generated from its config into [docs/env](env/) (`bun scripts/env-tables.ts`; `--check` runs in `bun run check`).

These are the settings that nothing else documents. Ranges are in `config.ts`.

| Setting                                                 | App                                         | Default                | What it does                                                                                             |
| ------------------------------------------------------- | ------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `PROBE_PORT`                                            | api, picture proxy, chat-door, image-worker | 8081, 8081, 8092, 8091 | The health listener. The api and the picture proxy share a default, so give one another port on one host |
| `PG_AUTH_USER`                                          | api                                         | `backend_auth`         | Postgres role for Better Auth's tables                                                                   |
| `PG_AUTH_POOL_MAX`                                      | api                                         | 5                      | Connections for that role                                                                                |
| `LOCK_POOL_MAX`                                         | api                                         | 4                      | Connections that hold advisory locks                                                                     |
| `MAIL_SMTP_URL`, `MAIL_FROM`                            | api                                         | none                   | Both or neither. With neither, no mail is sent                                                           |
| `DID_DOC_CACHE_MAX`, `HANDLE_CACHE_MAX`                 | api                                         | 10000                  | Entries in the in-process DID document and handle caches                                                 |
| `IDENTITY_DNS_TIMEOUT_MS`, `IDENTITY_HTTP_TIMEOUT_MS`   | api                                         | 3000, 5000             | Handle and DID lookups                                                                                   |
| `IMAGE_WORKER_TIMEOUT_MS`                               | api                                         | 30000                  | One conversion by the image worker                                                                       |
| `PICTURE_SOURCE_TIMEOUT_MS`, `PICTURE_SOURCE_MAX_BYTES` | picture proxy                               | 10000, 10000000        | The whole fetch of a source picture, and its size                                                        |
| `PICTURE_PROXY_MAX_IN_FLIGHT`                           | picture proxy                               | 8                      | Source fetches at once; more get 503                                                                     |
| `CHAT_PAGE_DIR`                                         | chat-door                                   | `/app/apps/chat/dist`  | The built chat page. In production it must hold `index.html`                                             |
| `TAP_ADMIN_PASSWORD`                                    | indexer                                     | none                   | Secret. Tap's admin password, sent as basic auth                                                         |
| `LISTEN_PORT`                                           | plugin-runner                               | 8080                   | Where the API reaches the runner                                                                         |
| `CORE_URL`                                              | plugin-runner                               | none, required         | The API's plugin-call listener, https or http to loopback                                                |
| `FGA_URL`, `FGA_STORE_ID`, `FGA_KEY` or `FGA_KEY_FILE`  | `bun run write-model` in `packages/authz`   | none                   | The store to write the model to (see `packages/authz/AGENTS.md`)                                         |

There is no `.env.example`. `deploy/environments/staging/staging.env.example` lists only the image digests.
