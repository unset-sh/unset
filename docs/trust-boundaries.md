# Trust boundaries

Who talks to whom in Unset, what crosses each boundary and what checks it today. Deployment wiring is in
`deploy/environments/staging/compose.yaml`; the [docs index](README.md) has the app map. This is today's picture: OpenFGA,
the workers, the indexer and the plugin callbacks are [changing](current-status.md#rules-that-are-changing), and each
boundary holds until its row lands.

## Actors

| Actor                             | Runs                                                                                     | Holds                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Browser                           | Web pages on unset.sh, the chat page on unset.cc, plugin frames                          | Session cookies, chat device keys                                            |
| Web (`apps/web`)                  | SvelteKit server rendering and the only caller of the API for pages                      | A client certificate for the API                                             |
| API (`apps/api`)                  | Product operations, sessions, `may()`, AT Protocol access, page and graph jobs           | The `backend` and `backend_auth` Postgres roles, the OpenFGA key, OAuth keys |
| Plugin runner                     | Each plugin run in a workerd process of its own                                          | Nothing secret: Core's public CA only                                        |
| Chat door (`apps/chat-door`)      | Chat sign-in on unset.cc, browser devices, lock keys                                     | The `door` Postgres role, its envelope key, a client cert                    |
| Synapse + `chat-server-policy`    | Matrix for direct messages                                                               | Encrypted messages; attachments in RustFS                                    |
| Image worker                      | Decodes uploads into metadata-free WebP                                                  | No API credentials or database access                                        |
| Indexer                           | Writes the AppView projection of public records from Tap events; serves no requests      | The `indexer` Postgres role                                                  |
| PDS and PLC                       | Members' records and identities (outside Unset, except staging's test PDS and group PLC) | The authoritative records                                                    |
| OpenFGA                           | Authorization facts                                                                      | Tuples projected from records and app data                                   |
| Postgres                          | Application data, Better Auth, the AppView, the door's schema                            | One role per process, two for the API                                        |
| Valkey (cache) and Valkey (queue) | Forgetful cache; persistent jobs, queue and tokens                                       | ACL users per process on the queue                                           |
| RustFS                            | S3-compatible object storage                                                             | Chat attachments, plugin packages                                            |

## Who decides who may read a page

A member chooses who sees their page in the page record on their own PDS. unset.sh keeps that choice in two stores of
its own, so it can decide without asking the PDS each time. The diagram shows where each fact lives and what reads it
today. Arrows are reads and writes.

```mermaid
flowchart TB
  record["Page record on the member's PDS<br/>the choice itself"]
  subgraph pg [Postgres]
    level["app.profile_level<br/>the level, and when it was read"]
    standing["app.member and app.erased_member<br/>who has an account, whose is erased"]
    queue["appview.page_change<br/>pages the page job must look at"]
  end
  fga["OpenFGA tuples<br/>owner, public, signed-in"]
  writer["API: requests and page job<br/>wiring/authz.ts"]
  reader["Reading a page<br/>modules/profile/visible-cards.ts"]

  record -->|"1. read under the page's lock"| writer
  writer -->|"2. queue the page"| queue
  writer -->|"3. later read wins"| level
  level -->|"4. level held now"| writer
  writer -->|"5. copy that level"| fga
  record -->|"must allow"| reader
  standing -->|"must not be closed"| reader
  level -->|"decides"| reader
  fga -.->|"decides only when AUTHZ_MODE=openfga"| reader
```

_The cards of a public or signed-in page show only when its record, the account's standing and the deciding store all
allow it. A page for followers, friends or chosen people needs the standing too; its space on the owner's PDS decides
the rest. The dotted path is off by default. With `AUTHZ_MODE=compare` OpenFGA decides, and Postgres is asked too to report differences._

**Writing a level.** Postgres keeps the time each level was read from the page record and refuses one read earlier, so
the order in which two writers finish does not matter there. OpenFGA has no such order, so a writer sends it whatever
Postgres holds, reads Postgres again, and repeats when that changed meanwhile. The page is queued before the first of
these writes and taken off the queue after the last check.

**Example: a member makes a public page theirs alone.** The API queues the page, records `owner-only` in
`app.profile_level`, removes the public and signed-in tuples from OpenFGA, and checks Postgres again. It then writes the
page record. Once the tuples are gone, a visitor is told that the page is restricted, whatever the page record or a copy
of it still says.

**A change made in another app.** The indexer queues the page when it sees its visibility change on the network, each
sign-in reads the page again, and once a day every signed-in member's page is queued. Until then unset goes by what it
last read. Someone another app took off a space's list, or out of a community, is still given the answer under way, for
30 seconds at most, and is refused with their next request. A card another app closed on the private page can stay
readable in its copies for longer; [0030](decisions/0030-a-card-keeps-the-store-it-came-from.md) says when.

**When something fails.** The member is told to try again, and the queued page stays. The API's page job takes it a minute
later and, holding the page's lock, copies the level Postgres holds to OpenFGA if it is the narrower one, then reads the
page record once more. Only that read can open a page. A level nobody has confirmed from the record is copied as
owner-only. A member's page leaves the queue only once its record
was read and both stores hold its level; after eight tries each further one logs `page.stuck`, and `pagesStuck` in `/health` counts such pages, but for one that was read and waits for its member to sign in. While a
decision cannot be had, a reader gets an error, never the page.

**When the page cannot be read**, because the member's PDS is down, both stores may agree on a level the member has
since changed in another app. The page keeps that level for a day from the first try that failed, so an outage of some hours
closes nothing. After a day it is closed to everyone but its owner (`page.closed_unread`), in Postgres even while
OpenFGA does not answer, and the job goes on looking. Only a read of the page starts a new day; a change that arrives
meanwhile does not. The copy in the AppView index does not keep the page open: it can be as old as the level.

**Two standings are decided before either store or a space is asked**
(`apps/api/src/shared/authz/public-page.ts`). A page is closed when its member was erased or their erasure has begun, when they came back and it
has not been read since, or when nobody could read it for a day: no one else sees a card of it, a private picture on one,
or the member in people search. Unless they are erased or being erased, their name, picture and description stay readable, as they are on
every restricted page. Someone who never signed in to unset.sh has nothing to decide from: once a read shows that nothing is held about them, their
public page's own record decides. OpenFGA is asked about them too, whoever decides, and has to hold nothing either.

**What this does not cover.** A write to OpenFGA already on its way cannot be called back, so a process that stalls and
then ends in the middle of one can leave an older level there until the page is next synced: at the member's next
sign-in, or within a day while they are signed in anywhere. The page's own record still limits it meanwhile. unset.sh
cannot take back what others have copied from a public repo.

The cases both stores must answer alike are in `apps/api/src/shared/authz/test-permission-cases.ts`; what each failure
leaves behind is in `apps/api/src/wiring/authz.integration.test.ts`.

## Boundaries and their checks

**Browser to web.** Sessions ride `__Host-` cookies; forms pass SvelteKit's origin check; the page's CSP limits
scripts and images to the app's own origin. A hidden button is never permission: every action is checked again by the
API. Until N31 a browser session ends with the member's AT Protocol grant. After it, browser sessions and PDS
credentials are separate: losing the grant asks the member to reconnect, and erasure ends both at once.

**Web to API.** Mutual TLS from one internal CA (`apps/api/src/config.ts`), then the member's session token as a
bearer credential. Every product route names its resource and action, and `may()` in `packages/authz` decides,
from the `backend` role's own reads in Postgres, refusing when Postgres cannot answer. OpenFGA holds the same facts and can
decide again (`AUTHZ_MODE` in [the API's settings](env/api.md)), until N13 ends. The cards
of a public or signed-in page show to someone other than its owner only when its record and the decision both allow it, so
while the decision cannot be had a visitor gets an error instead of the page. A page for followers, friends or chosen
people is decided by its space on the owner's PDS, once Postgres says the page is not closed. [Who decides who may read a
page](#who-decides-who-may-read-a-page) follows one page through that.

**Request bodies.** The API reads a body up to its route's cap and for a limited time, whatever length it declares, before
anything parses it (`apps/api/src/serve.ts`). A picture is read only once its sender's session is known
(`apps/api/src/shared/http/upload-places.ts`). Every listener of ours names a body cap, which the scan rule
`listener-names-body-cap` requires. Web refuses a form that declares no length, and reads an
agent's call up to 32 KiB, the API's own cap for it (`MAX_REQUEST_BODY_BYTES` in `packages/server-kit`), and for 10
seconds (`apps/web/server.ts`).

**Outside to API.** Traefik names no route to the API, though it shares two networks with it (`chat`, `pds-api`), so the
route files and the API's client certificate keep it private. `deploy/test/health/staging-ports.test.ts` reads the
staging files for both, and `apps/web/src/gate.test.ts` asks the built web server for private API routes and the
OpenAPI description, which it answers itself. No test yet asks a running Traefik.

**Chat door to API.** Mutual TLS, then a signed envelope per request: the door's key (kid `door`, audience `api`),
at most 60 seconds old, accepted once, with an exact field set (`apps/api/src/modules/chat/index.ts`, the
`contact` route). A refused envelope is `door_refused`.

**Chat door to Synapse, browser to Synapse.** The door redeems an API ticket for a Matrix login; `chat-server-policy`
allows only ticket sign-in and encrypted two-person rooms. Message content is encrypted in the browser, so Synapse and
RustFS hold ciphertext only.

**API to plugin runner.** The API opens one WebSocket for each run (`apps/api/src/libs/plugin-sandbox/index.ts`). The
plugin's calls to Core come back on it, and the socket alone says which member, plugin and granted operations they are
for, so no message names them. The runner connects to nothing and holds no session, token or secret.
The runner itself accepts any caller that reaches it: only the API and the runner join the internal `plugins` network,
which `scripts/staging-networks.test.ts` pins. That is an accepted risk until k3s or outside plugin authors bring
mutual TLS to the runner. On [K3s staging](../deploy/environments/k3s-staging/README.md#what-runs-where) network rules
take the place of that network; the runner still has no mutual TLS there.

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
read by someone else is held to that level until every write has landed. This does not wait for the member's PDS: while it
is away, the choice is in effect here and written there later. A card or picture the member deletes is held the same
way: the deletion is tried again, and after a refusal the member decides, with it hidden meanwhile. After that, versions the index has from before
stay hidden. A failure or a retry never opens anything, and only the member asking again lifts it
([decision 0023](decisions/0023-a-pending-change-only-removes-access.md)). This covers what unset shows: the member's
PDS answers anyone directly until the public copy is deleted.

**PDS to indexer.** Tap delivers public record events; the indexer writes only the AppView projection, and the PDS
stays authoritative. Tap answers only requests that carry its admin password, and shares a network with the PDS,
the indexer and its proxy alone. It has no route out: it reaches plc.directory and members' servers through
Smokescreen, which refuses private addresses.

**Services to data stores.** Postgres gives each process its own role: `migrator`, `backend`, `door` and `indexer`. The
API has a second one, `backend_auth`, for Better Auth's tables, and `backend` has no access to those. Only `migrator` can change the schema;
the queue Valkey gives each its own ACL user; the API reaches OpenFGA with a key file.

## Known gaps

- The API cannot tell which caller a client certificate names (P15). A certificate alone opens nothing private, which
  `apps/api/src/app-tests/door-certificate.test.ts` checks on every route.
  [Decision 0027](decisions/0027-the-chat-door-gets-its-own-api-listener.md) proposes a listener for each caller.
