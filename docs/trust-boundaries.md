# Trust boundaries

Who talks to whom in Unset, what crosses each boundary and what checks it today. Deployment wiring is in
`deploy/environments/staging/compose.yaml`; the [docs index](README.md) has the app map. This is today's picture: OpenFGA,
the workers, the indexer and the plugin callbacks are [changing](current-status.md#rules-that-are-changing), and each
boundary holds until its row lands.

## Actors

| Actor                             | Runs                                                                                     | Holds                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Browser                           | Web pages on unset.sh, the chat page on unset.cc, plugin frames                          | Session cookies, chat device keys                            |
| Web (`apps/web`)                  | SvelteKit server rendering and the only caller of the API for pages                      | A client certificate for the API                             |
| API (`apps/api`)                  | Product operations, sessions, `may()`, AT Protocol access                                | The `backend` Postgres role, the OpenFGA key, OAuth keys     |
| Graph worker                      | The API's image (`src/graph-worker.ts`): relationship sync and page visibility sync      | The API's configuration                                      |
| Plugin worker                     | The API's image (`src/plugin-worker.ts`): takes plugin events off the queue Valkey       | Its own signing key and client certificate, no shared secret |
| Plugin runner                     | Each plugin call in its own workerd isolate                                              | Nothing secret: Core's public CA only                        |
| Chat door (`apps/chat-door`)      | Chat sign-in on unset.cc, browser devices, lock keys                                     | The `door` Postgres role, its envelope key, a client cert    |
| Synapse + `chat-server-policy`    | Matrix for direct messages                                                               | Encrypted messages; attachments in RustFS                    |
| Image worker                      | Decodes uploads into metadata-free WebP                                                  | No API credentials or database access                        |
| Indexer                           | Writes the AppView projection of public records from Tap events; serves no requests      | The `indexer` Postgres role                                  |
| PDS and PLC                       | Members' records and identities (outside Unset, except staging's test PDS and group PLC) | The authoritative records                                    |
| OpenFGA                           | Authorization facts                                                                      | Tuples projected from records and app data                   |
| Postgres                          | Application data, Better Auth, the AppView, the door's schema                            | One role per process                                         |
| Valkey (cache) and Valkey (queue) | Forgetful cache; persistent queue and tokens                                             | ACL users per process on the queue                           |
| RustFS                            | S3-compatible object storage                                                             | Chat attachments, plugin packages                            |

## Boundaries and their checks

**Browser to web.** Sessions ride `__Host-` cookies; forms pass SvelteKit's origin check; the page's CSP limits
scripts and images to the app's own origin. A hidden button is never permission: every action is checked again by the
API. Until N31 a browser session ends with the member's AT Protocol grant. After it, browser sessions and PDS
credentials are separate: losing the grant asks the member to reconnect, and erasure ends both at once.

**Web to API.** Mutual TLS from one internal CA (`apps/api/src/config.ts`), then the member's session token as a
bearer credential. Every product route names its resource and action, and `may()` in `packages/authz` decides,
refusing when OpenFGA cannot answer.

**Chat door to API.** Mutual TLS, then a signed envelope per request: the door's key (kid `door`, audience `api`),
at most 60 seconds old, accepted once, with an exact field set (`apps/api/src/modules/chat/index.ts`, the
`contact` route). A refused envelope is `door_refused`.

**Chat door to Synapse, browser to Synapse.** The door redeems an API ticket for a Matrix login; `chat-server-policy`
allows only ticket sign-in and encrypted two-person rooms. Message content is encrypted in the browser, so Synapse and
RustFS hold ciphertext only.

**Plugin worker to API.** Mutual TLS, then a bearer token from a 10-minute session the worker opens with its own
signed envelope (kid `plugin-worker`). `workerAuthz` in `apps/api/src/server/http/route-guards.ts` refuses a token that is not
live (401) and answers 503 when the token store cannot.

**API to plugin runner.** The API opens one WebSocket for each run (`apps/api/src/libs/plugin-sandbox/index.ts`). The
plugin's calls to Core come back on it, and the socket alone says which member, plugin and granted operations they are
for, so no message names them. The runner connects to nothing and holds no session, token or secret.
The runner itself accepts any caller that reaches it: only the API and the runner join the internal `plugins` network,
which `scripts/staging-networks.test.ts` pins. That is an accepted risk until k3s or outside plugin authors bring
mutual TLS to the runner.

**Plugin frames.** A plugin's UI loads in an iframe with `sandbox="allow-scripts"` and no same-origin access
(`apps/web/src/routes/(app)/plugins/[name]/+page.svelte`), from content-hashed files.

**API to image worker.** Mutual TLS in both directions. The worker decodes each job apart from every API credential
and database.

**API to PDS and PLC.** The member's AT Protocol OAuth grant; every caller-influenced outbound connection goes
through the egress guard (`apps/api/src/libs/egress/`), which vets the resolved address. Link previews and
agents' client metadata, whose addresses a member or an agent picks, use a guard without the `INTERNAL_HOSTS`
exception, so they never reach unset's own PDS.

**Account status.** An inactive event hides an account at once. Only its PDS's own answer shows it again, because a
replayed or late event could otherwise lift a restriction (`apps/api/docs/libs.md`, AppView indexer).

**Changes to fewer people.** A card or page made less open is recorded in Postgres before any other write, and every
read by someone else is held to that level until every write has landed. After that, versions the index has from before
stay hidden. A failure or a retry never opens anything, and only the member asking again lifts it
([decision 0023](decisions/0023-a-pending-change-only-removes-access.md)). This covers what unset shows: the member's
PDS answers anyone directly until the public copy is deleted.

**PDS to indexer.** Tap delivers public record events; the indexer writes only the AppView projection, and the PDS
stays authoritative. Tap answers only requests that carry its admin password, and shares a network with the PDS and
the indexer alone.

**Services to data stores.** Postgres gives each process its own role (`migrator`, `backend`, `door`, `indexer`), and
only `migrator` can change the schema;
the queue Valkey gives each its own ACL user; the API reaches OpenFGA with a key file.

## Known gaps

- The API does not yet check, per route, which caller a client certificate names (P15).
- Input size caps are not yet complete across routes and listeners (P14).
