# Trust boundaries

Who talks to whom in Unset, what crosses each boundary and what checks it today. Deployment wiring is in
`deploy/environments/staging/compose.yaml`; the [docs index](README.md) has the app map. This is today's picture:
the indexer, plugin packages and browser sessions are [changing](current-status.md#rules-that-are-changing), and each
boundary holds until its row lands.

## Actors

| Actor                             | Runs                                                                                     | Holds                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Browser                           | Web pages on unset.sh, the chat page on unset.cc, plugin frames                          | Session cookies, chat device keys                           |
| Web (`apps/web`)                  | SvelteKit server rendering and the only caller of the API for pages                      | A client certificate for the API                            |
| API (`apps/api`)                  | Product operations, sessions, `may()`, AT Protocol access, page and graph jobs           | The `backend` and `backend_auth` Postgres roles, OAuth keys |
| Plugin runner                     | Each plugin run in a workerd process of its own                                          | Nothing secret: Core's public CA only                       |
| Chat door (`apps/chat-door`)      | Chat sign-in on unset.cc, browser devices, lock keys                                     | The `door` Postgres role, its envelope key, a client cert   |
| Synapse + `chat-server-policy`    | Matrix for direct messages                                                               | Encrypted messages; attachments in RustFS                   |
| Image worker                      | Decodes uploads into metadata-free WebP                                                  | No API credentials or database access                       |
| Indexer                           | Writes the AppView projection of public records from Tap events; serves no requests      | The `indexer` Postgres role                                 |
| PDS and PLC                       | Members' records and identities (outside Unset, except staging's test PDS and group PLC) | The authoritative records                                   |
| Postgres                          | Application data, Better Auth, the AppView, the door's schema                            | One role per process, two for the API                       |
| Valkey (cache) and Valkey (queue) | Forgetful cache; persistent jobs, queue and tokens                                       | ACL users per process on the queue                          |
| RustFS                            | S3-compatible object storage                                                             | Chat attachments, plugin packages                           |

## Who decides who may read a page

A member chooses who sees their page in the page record on their own PDS. unset.sh keeps that choice in Postgres, so it can decide without asking the PDS each time. The diagram shows where each fact lives and what reads it
today. Arrows are reads and writes.

```mermaid
flowchart TB
  record["Page record on the member's PDS<br/>the choice itself"]
  subgraph pg [Postgres]
    level["app.profile_level<br/>the level, and when it was read"]
    standing["app.member and app.erased_member<br/>who has an account, whose is erased"]
    queue["appview.page_change<br/>pages the page job must look at"]
  end
  writer["API: requests and page job<br/>wiring/authz.ts"]
  reader["Reading a page<br/>modules/profile/visible-cards.ts"]

  record -->|"1. read under the page's lease"| writer
  writer -->|"2. later read wins"| level
  writer -->|"what is left undone"| queue
  record -->|"must allow"| reader
  standing -->|"must not be closed"| reader
  level -->|"decides"| reader
```

_The cards of a public or signed-in page show only when its record, the account's standing and the recorded level all
allow it. A page for followers, friends or chosen people needs the standing too; its space on the owner's PDS decides
the rest._

**Writing a level.** Postgres keeps the time each level was read from the page record and refuses one read earlier, so
the order in which two writers finish does not matter. Fewer people is recorded before the page record is written, more
people after it, so a process that dies in between leaves the page closed to those the change is about.

**Example: a member makes a public page theirs alone.** The API records the change in
`app.page_narrowing`, then `owner-only` in `app.profile_level`. From then on a visitor is told that the page is restricted, whatever the page record or a copy of
it still says. It then writes the page record.

**A change made in another app.** The indexer queues the page when it sees its visibility change on the network, each
sign-in of someone who has agreed to the terms reads the page again, as does agreeing. What Tap missed is found once a
day, after the API's channel to Tap opened again and once Tap read a repo afresh, by comparing the index with each PDS; a page that cannot be compared, or that the index does
not have, is read from its PDS instead. Until then unset goes by what it last read. Nothing is compared where the API has no
`PG_INDEXER_PASSWORD`.

**A member on a server Tap does not listen to.** Tap hears the servers named in `INDEXED_SERVERS`. A member who moves
their account elsewhere is no longer heard of, so the copy in the index is not believed: each visit reads the page record, the
cards and whether the account is served from the server they are on now, and gets an error while that server is away. People search leaves them out. Their
changes to fewer people there count at the next visit. A move itself is noticed within five minutes (`IDENTITY_CACHE_TTL_S`), and until then unset goes by the index. The recorded level is still
needed: a page they open to more people there stays closed until it is read again, at their next sign-in or the daily look.

**A member who comes back** from such a server brings changes nobody here heard of. The server they left had them
deactivated, and Tap told of it: from then on none of their rows in the index counts until it is confirmed, whether or not
anyone looked meanwhile. Until then their page is read from their server, and search leaves them out. Someone whose old server never
deactivated them is noticed by the daily comparison instead. What that has not seen before they are back is shown as it was
until Tap has read their repo again.

Someone another app took off a space's list, or out of a community, is still given the answer under way, for
30 seconds at most, and is refused with their next request. The API holds to that with one time for the whole read of a page, a picture
or what only a community's members may see: 22 seconds from before the first credential is asked for to the last look (`apps/api/src/shared/change-time.ts`
`inReadTime`). When it is over the calls still under way are stopped, whatever comes later is thrown away, and the reader is told to try again.

**The moment that decides.** Right before anyone but the owner is given cards or a picture, one statement in Postgres
reads the owner's changes to fewer people, how the owner's account stands and how the reader's does. A change committed
before it is in the answer. One committed after it applies to the next request. A card another app closed on the private page can stay
readable in its copies for longer; [0030](decisions/0030-a-card-keeps-the-store-it-came-from.md) says when.

**What one view asks members' servers.** For a public or signed-in page, in this order: whether the owner blocked the
viewer; the viewer's own side of the two relationships, once the page may be shown; the audience spaces, side by side;
and last the owner's private page. That page decides which copies show, so a card another app removed or kept to fewer
people while the copies were read is not shown, and one that shows comes with the address it has now. Which spaces are asked follows from the viewer, not from the cards, so
how long the answer takes does not tell someone that there are cards kept from them: the followers' and friends' spaces
when the viewer's own side says so, and the space of the people chosen every time, as only the owner's side knows who is
in it. A viewer the owner blocked is answered as a visitor, after fewer calls. One who measures closely could tell; that
is accepted, as what they get already differs from what a member gets. A view restores each member's session once, asks before each read that its credentials are still the ones stored, and
looks for their private space once (`apps/api/src/shared/one-view.ts`). It keeps no record, no decision and no credential
of a space for the next view.

**When something fails.** The member is told to try again, and the page is queued. The API's page job takes it within
seconds and, holding the page's lease, reads the
page record once more. Only that read can open a page. A level nobody has confirmed from the record opens the page to its
owner alone. A member's page leaves the queue only once its record was read and its level is recorded; after eight tries each further one logs `page.stuck`, and `pagesStuck` in `/health` counts such pages, but for one that was read and waits for its member to sign in, and one that was closed as below while its member is signed in nowhere. While a
decision cannot be had, a reader gets an error, never the page.

**When the page cannot be read**, because the member's PDS is down, the recorded level may be one the member has
since changed in another app. The page keeps that level for a day from the first try that failed, so an outage of some hours
closes nothing. When what Tap delivered of it is for fewer people than the recorded level, the page is held to that at
once; what is for more people waits for the PDS. After a day it is closed to everyone but its owner (`page.closed_unread`), and the job goes on looking. Only a read of the page starts a new day; a change that arrives
meanwhile does not. The copy in the AppView index does not keep the page open: it can be as old as the level.

**Two standings are decided before the level or a space is asked**
(`apps/api/src/shared/authz/public-page.ts`). A page is closed when its member was erased or their erasure has begun, when they came back and it
has not been read since, or when nobody could read it for a day: no one else sees a card of it, a private picture on one,
or the member in people search. Unless they are erased or being erased, their name, picture and description stay readable, as they are on
every restricted page. Someone who never signed in to unset.sh has nothing to decide from: once a read shows that nothing is held about them, their
public page's own record decides.

**What this does not cover.** unset.sh cannot take back what others have copied from a public repo.

Who may do what, case by case, is in `apps/api/src/shared/authz/test-permission-cases.ts`; what each failure
leaves behind is in `apps/api/src/wiring/authz.integration.test.ts`.

## Boundaries and their checks

**Browser to web.** Sessions ride `__Host-` cookies; forms pass SvelteKit's origin check; the page's CSP limits
scripts and images to the app's own origin. A hidden button is never permission: every action is checked again by the
API. Browser sessions and PDS credentials are separate: losing the grant leaves the member signed in and refuses
whatever needs their PDS until they reconnect, and erasure ends both, the sessions first.

A session alone does not change how its member confirms it's them: that takes a passkey, an authenticator code or a backup
code once the member has one, never a mailed code, and the member is told in their other sessions and by mail
([Ways to confirm](../apps/api/docs/domains.md#ways-to-confirm)).

**Web to API.** Mutual TLS from one internal CA (`apps/api/src/config.ts`), then the member's session token as a
bearer credential. Every product route names its resource and action, and `may()` (`apps/api/src/shared/authz`) decides,
from the `backend` role's own reads in Postgres, refusing when Postgres cannot answer. The cards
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

**Plugin frames.** A plugin's UI loads in an iframe with `sandbox="allow-scripts"` and no same-origin access, from
content-hashed files. Around it is a wrapper page of ours
(`apps/web/src/routes/(app)/plugins/[name]/wrapper/[ui]/+server.ts`) whose `frame-src` admits that one page, since what a frame may navigate to
is decided by the page around it. The wrapper hands it one message port for each opening. Both answer only a request for a frame
(`Sec-Fetch-Dest: iframe`); a browser that does not send the header is refused. WebRTC is not covered by any of this
([Known limits](plugins.md#known-limits)).

**API to image worker.** Mutual TLS in both directions. The worker decodes each job apart from every API credential
and database.

**API to PDS and PLC.** The member's AT Protocol OAuth grant; every caller-influenced outbound connection goes
through the egress guard (`apps/api/src/libs/egress/`), which vets the resolved address. Link previews and
agents' client metadata, whose addresses a member or an agent picks, use a guard without the `INTERNAL_HOSTS`
exception, so they never reach unset's own PDS. The API reads four previews at once and one for each member, since each
holds a page and a picture in memory. A private picture is held whole too, so a process reads at most 48 at once,
16 from one server and 6 of one member's; its answer may be as large as the largest picture unset makes, and any other answer to a member's
session at most 1 MiB (`apps/api/docs/libs.md`, Answers from AT Protocol servers).

**Account status.** An inactive event hides an account at once. Only its PDS's own answer shows it again, because a
replayed or late event could otherwise lift a restriction (`apps/api/docs/libs.md`, AppView indexer).
While an account is inactive, requests and background work alike only take away: nothing of its member's is opened,
published or sent, and what waits is done when the account is active again.

**How long a wrong "active" can last.** The status comes from Tap within seconds. An account on a server Tap does not listen
to is asked for at each visit. Without Tap, each member's own PDS is
asked about once an hour, at a random moment of the hour, so an inactive account counts as active for two hours at most
while its PDS answers. The limits:

- A PDS that does not answer is asked again, up to an hour apart, and the account stays as it was until it answers.
- The questions are at most two a second for the whole installation. Past about 7,000 members a round takes longer than
  an hour, and longer in proportion. Accounts held as inactive go first.
- An account the index has no status of counts as active and is not asked about: a member Tap has never reported.
- A PDS is believed about its own accounts, in either direction.

**Changes to fewer people.** A card or page made less open is recorded in Postgres before any other write, and every
read by someone else is held to that level until every write has landed. This does not wait for the member's PDS: while it
is away, the choice is in effect here and written there later. A card or picture the member deletes is held the same
way: the deletion is tried again, and after a refusal the member decides, with it hidden meanwhile. After that, versions the index has from before
stay hidden. A failure or a retry never opens anything, and only the member asking again lifts it
([decision 0023](decisions/0023-a-pending-change-only-removes-access.md)). This covers what unset shows: the member's
PDS answers anyone directly until the public copy is deleted.

**PDS to indexer.** Tap delivers public record events; the indexer writes only the AppView projection, and the PDS
stays authoritative. Tap answers only requests that carry its admin password, and shares a network with the PDS,
what reads it (the indexer or the API) and its proxy alone. It has no route out: it reaches plc.directory and members' servers through
Smokescreen, which refuses private addresses.

**Services to data stores.** Postgres gives each process its own role: `migrator`, `backend`, `door` and `indexer`. The
API has a second one, `backend_auth`, for Better Auth's tables, and `backend` has no access to those. Only `migrator` can change the schema;
the queue Valkey gives each its own ACL user. `backend` cannot write the index of public records, with
one exception: it may say what a member's PDS has at a record that waits to be confirmed, which shows or deletes that
record. The database takes its word for it, so whoever holds that login could show a waiting record that was deleted.
Where the API reads the public records itself, today only on the
[K3s staging](../deploy/environments/k3s-staging/README.md#who-reads-the-public-records), its process holds the `indexer`
login and Tap's admin password as well. Whoever took over that process could then write the whole index. Requests still
use `backend`, so a mistake in one of their statements cannot.

## Known gaps

- A member who lost their passkey and has only the security email left cannot change their ways to confirm until recovery
  ([decision 0004](decisions/0004-recovery-proves-identity-inside-unset.md)) is built.
- A mailed code still confirms deleting the account at once, also for a member who has a passkey.
- The API cannot tell which caller a client certificate names (P15). A certificate alone opens nothing private, which
  `apps/api/src/app-tests/door-certificate.test.ts` checks on every route.
  [Decision 0027](decisions/0027-the-chat-door-gets-its-own-api-listener.md) proposes a listener for each caller.
