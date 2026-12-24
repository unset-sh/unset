# deploy

This page describes what runs today. The indexer and the plugin store go away step by step, and
each stays until its row lands ([what changes, and when](../docs/current-status.md#rules-that-are-changing)).

How the Unset stack is put up (agent-kit org-0023). This folder started clean on 2026-11-25. Nothing in it comes
from `unset-sh/deployment`.

| Folder                | What it holds                                                                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services/<group>/`   | One group of containers and its settings: a folder for each piece of outside software, and `unset/` for our own images. One `compose.yaml` each, and a `kubernetes.yaml` for those that also run on K3s. |
| `environments/<env>/` | Where the stack runs (`chatbrowser`, `staging` and `k3s-staging`, later `production`): which groups, that environment's values and secret file paths. No secret values.                                  |
| `test/`               | The health checks that read the environments' compose files (`test/health`).                                                                                                                             |

A group is named after its software, never after a runtime: there is no `docker/` and `podman/` copy. A runtime-specific
file (a Podman systemd unit, if we adopt them) sits beside the group's compose file. The agent services (DeepWiki,
Langfuse) are not part of the product stack; they live with their tools in `.agents/tools/<tool>/service/`. The root
`compose.yaml` is not an environment. It holds only the services `bun test` needs, and extends a few services from
`services/matrix` and `services/rustfs`.

For the Linux homelab VM behind Pangolin, follow [Run staging](environments/staging/README.md). It includes
Traefik with Let's Encrypt/deSEC DNS-01, internal TLS, first-boot database/model setup and the upstream
certificate-verification prerequisite, and the four simulated testers (`apps/personas`). Staging
configuration requires Alex's review and owner-supplied secrets.

A second staging for the refactor is being built beside it on Kubernetes: [K3s staging](environments/k3s-staging/README.md)
says what runs where, how to deploy, check and recover it, and what does not work yet.

## services/

Each group's `compose.yaml` holds what every environment shares: the image of outside software (by digest), its
hardening, health check and files. It leaves out what an environment decides: networks, volumes, secrets, ports,
limits and, for our own images, the image itself. Read the comments at the top of a group's compose file for its
details; the tables give the overview. "Talks to it" says which part of unset uses the software, and over which network
(names as in staging).

### traefik

[Traefik](https://doc.traefik.io/traefik/) 3.7, the edge. `extension/` is the request id plugin, our Go code that runs
inside it (`extension/src/github.com/unset-sh/requestid`, mounted at `/plugins-local`; instructions in
[AGENTS.md](services/traefik/AGENTS.md)).

| Question      | Answer                                                                                                                                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Why we use it | It ends HTTPS and adds the visitor's address to `X-Forwarded-For`, which web's trusted-proxy setting reads.                                                                                                                            |
| Talks to it   | Visitors, through the Pangolin connector (`connector`). It reaches web (`web-edge`), the chat door and Synapse (`chat`), the PDS (`pds`, `pds-api`), the group host (`groups`) and the testers (`personas`). It never reaches the API. |
| Data it holds | Certificates and the ACME account (a bind mount on the host); no database.                                                                                                                                                             |

### atproto

| Software ([docs](https://atproto.com/specs/atp))                          | Container                          | Why we use it                                                                                                 | Talks to it                                                                                                                                                         | Data it holds                                |
| ------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [PDS](https://github.com/bluesky-social/pds)                              | `pds`                              | Members' repos live here; the PDS is authoritative for their records.                                         | The API (`pds-api`, through Traefik), Tap (`pds-tap`), the tester enrolment jobs and Ozone (`pds`).                                                                 | `pds-data`: repos and blobs.                 |
| [did-method-plc](https://github.com/did-method-plc/did-method-plc)        | `plc-directory`, `plc-db`          | Staging's own PLC directory, for the groups' `did:plc` only. Its own Postgres leaves the shared server alone. | The `plc` fall-through (`plc`).                                                                                                                                     | `plc-data`: the groups' DID histories.       |
| [Tap](https://github.com/bluesky-social/indigo/tree/main/cmd/tap)         | `tap`, `tap-data-owner`            | Follows members' repos on the PDS and hands their records to the indexer.                                     | The indexer (`index`), with the admin password; Tap reaches the PDS (`pds-tap`), and plc.directory and members' servers through its own Smokescreen (`tap-egress`). | `tap-data`: its SQLite database.             |
| Atmosphere Groups' group host ([protocol](../docs/protocol/community.md)) | `group-host`, `group-host-console` | Hosts the groups; the console is its admin UI.                                                                | The API (`https://groups.staging.unset.ac`, through Traefik) and Traefik (`groups`); it reaches the PLC fall-through (`groups`).                                    | `group-host-data`: database, blobs and keys. |

Staging adds `plc`, the fall-through, from [environments/staging/plc](environments/staging/plc).

### matrix

| Software                                                        | Container                                        | Why we use it                                                                                                                                                                       | Talks to it                                                                                                                       | Data it holds                                         |
| --------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| [Synapse](https://element-hq.github.io/synapse/latest/) 1.165.0 | `synapse`, `synapse-db`, `synapse-media-account` | unset.cc chat's homeserver, with the encrypted-DM-only room policy and the ticket sign-in ([README](services/matrix/README.md)). Its image is built from `apps/chat-server-policy`. | The chat door, the API and Traefik (`chat`); it pushes to the door's count port only. Its media goes to RustFS (`synapse-media`). | `synapse-data`: its own Postgres. Media is in RustFS. |

`client-allowlist.json` and `client-routes.ts` generate the Traefik routes for the Matrix client API.

### postgres, valkey, rustfs

| Software                                                        | Container(s)                     | Why we use it                                                                                                                                                                            | Talks to it                                                                                                      | Data it holds                                                                                                                   |
| --------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [Postgres](https://www.postgresql.org/docs/18/) 18 (`postgres`) | `postgres`                       | The one server every Unset service with a database uses, each with its own database and role. The environment's init script creates them on first start of an empty volume.              | The API and its processes, the indexer and the chat door (`data`).                                               | `postgres-data`.                                                                                                                |
| [Valkey](https://valkey.io/docs/) 9.2.2 (`valkey`)              | `valkey`, `valkey-queue`         | `valkey` is the cache (picture drafts, check verdicts), nothing on disk. `valkey-queue` keeps the background jobs and limits in an append-only file, written to disk before each answer. | The API (both), on `data`. On K3s web counts its rate limits in `valkey-queue` too.                              | `valkey-queue-data`: the append-only file.                                                                                      |
| [RustFS](https://docs.rustfs.com/) 1.0.7 (`rustfs`)             | `rustfs`, `plugin-store-account` | The S3-compatible object store (`apps/api/src/libs/{media-bucket,plugin-store,plugin-data}`): Synapse's media, the plugin packages and plugins' stored values.                           | Synapse (`synapse-media`), the API's delete-only media key (`media-delete`), the package store (`plugin-store`). | `rustfs-data`. Buckets: `unset`, `synapse-media`, `plugin-packages`, `picture-cache`, `plugin-data` (`bootstrap/buckets.json`). |

`rustfs/plugin-store/` and `rustfs/plugin-data/` hold the account
script and policies that give the API and the publisher their own keys ([RustFS instructions](services/rustfs/AGENTS.md)).

### ozone, searxng, smokescreen, mailpit

| Software                                                             | Container(s)                     | Why we use it                                                                                                                                                 | Talks to it                                                                                  | Data it holds                         |
| -------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------- |
| [Ozone](https://github.com/bluesky-social/ozone) (`ozone`)           | `ozone`, `ozone-db`              | Unset's moderation service: the moderators' queue for members' reports and the labels the picture check reads ([README](services/ozone/README.md)).           | The API (`moderation`), members' PDSes through Traefik.                                      | `ozone-data`: its own Postgres.       |
| [SearXNG](https://docs.searxng.org/) (`searxng`)                     | `searxng`                        | The web half of the palette's search ([README](services/searxng/README.md)). `extension/` is our plugin that returns JSON image results.                      | Only the API (`search`). It has no route out except through Smokescreen.                     | Nothing; a new secret key each start. |
| [Smokescreen](https://github.com/stripe/smokescreen) (`smokescreen`) | `smokescreen`, `smokescreen-tap` | The only way out for SearXNG and for Tap, one instance each: an HTTP CONNECT proxy that refuses private addresses ([README](services/smokescreen/README.md)). | SearXNG (`searxng-proxy`) and Tap (`tap-egress`); their own way out is `smokescreen-egress`. | Nothing.                              |
| [Mailpit](https://mailpit.axllent.org/docs/) (`mailpit`)             | `mailpit`                        | A mail catcher for local development: the API's confirmation codes land here. Staging sends no mail yet.                                                      | The API, when `UNSET_ENV` is `dev` or `test` (`mail`). No environment includes it today.     | Up to 500 messages, in memory.        |

### unset

Our own deployables. The API's image also runs the other processes; each is one service with its own command.

| Container          | What it is                                                                           | Talks to it / data                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `api`, `migrate`   | `apps/api`; `migrate` runs `packages/db`'s migration command once and ends.          | Web and the processes below (`app`, mutual TLS); Postgres, Valkey, RustFS, SearXNG, PDS and others. |
| `indexer`          | The API's image with `src/indexer.ts`: writes Tap's records into the AppView tables. | Tap and Postgres (`index`, `data`), as role `indexer`.                                              |
| `plugin-runner`    | `apps/plugin-runner`: each plugin run in its own workerd process, no network.        | Only the API (`plugins`).                                                                           |
| `image-worker`     | `apps/image-worker` decodes pictures.                                                | The API alone (`images`, mutual TLS).                                                               |
| `web`, `chat-door` | `apps/web`; `apps/chat-door`, unset.cc's door.                                       | Traefik (`web-edge`, `edge`), the API and Postgres.                                                 |

`unset/plugin-store/publish.ts` is described in [Plugin store](#plugin-store). The simulated testers (`personas-*`, from
`apps/personas`) are staging only and defined in `environments/staging/unset.override.yaml`.

## environments/

An environment's `compose.yaml` has a top-level
[`include`](https://docs.docker.com/reference/compose-file/include/) entry for each group it runs, in the form that
merges a second file:

```yaml
include:
  - path: [../../services/atproto/compose.yaml, ./atproto.override.yaml]
```

The override beside it holds that environment's own values for the group, merged onto the group's file as `-f a -f b`
would (`!override` and `!reset` work). Rules:

- Relative paths in an override are read from the group's folder, the first file of the entry, not from the override's
  own folder: staging's `traefik.override.yaml` mounts `../../environments/staging/traefik`.
- The environment's `compose.yaml` declares the networks, volumes, configs and secrets once. An included file may name
  them without declaring them (checked with Compose v5.7.1).
- A service the environment does not run is removed with `name: !reset null` in the override. Staging runs every group
  but `mailpit`; `chatbrowser` resets Tap, the group host and the other services it has no use for.
- An `internal` network has no way out, but its containers still reach whatever the Docker host listens on, at the host's
  address on that network. `driver_opts: { com.docker.network.bridge.gateway_mode_ipv4: isolated }` takes that address
  away ([gateway modes](https://docs.docker.com/engine/network/port-publishing/#gateway-modes), Docker Engine 28 or newer;
  an older one refuses to create the network). `chatbrowser` and staging set it on `images`. Remove the
  containers on a network before changing this: `docker compose up` (v5.8.1) replaces the network under a running stack,
  and a container it did not recreate is then no longer found by its service name.
- Images of our own are named in the override (staging pins digests, `chatbrowser` builds locally), because a variable
  with `:?` in an included file would fail where it is unset. A digest written into staging's files, rather than set in
  Coolify, also needs its source commit in
  [`pinned-images.json`](environments/staging/pinned-images.json), or the deploy refuses it.

Staging is flattened by [`generate-coolify.py`](environments/staging/generate-coolify.py) into `compose.coolify.yaml`,
the file Coolify deploys; run it after any change to staging's compose files, and `--check` verifies it. `chatbrowser`
is brought up with `up.sh`.

### environments/staging/plc

Staging's PLC fall-through: `overlay.ts` (run by the Bun image) answers reads from staging's own directory and asks
`plc.directory` on a 404. Its `Dockerfile` builds the directory's image, `image-staging-plc.yml` publishes it, and
`scripts/plc-overlay.test.ts` tests the overlay. Nothing imports it.

## test/

`test/health` holds a small compose stack and the tests for the indexer's health check
(`health.test.ts`), and `staging-ports.test.ts`, which checks staging's flattened file: no service
publishes a host port and the indexer keeps its health check.

`test/atproto` runs staging's own PDS, Tap, migrations and indexer from that flattened file, closed off from the
internet and with synthetic accounts (`atproto.test.ts`). It reads the synchronous mode of the running PDS's SQLite
connections, tries Tap and the PDS without a password, with a wrong one and from networks they do not serve, and kills
each while records are being written. A killed container keeps the kernel's page cache, so it does not stand for a
power cut.

## Add a service

1. Find the group of the software, or add `services/<software>/compose.yaml` named after it; our own image goes in
   `services/unset/`.
2. Put what every environment shares in the group file (digest-pinned image, hardening, health check, mounted files). Do not
   declare networks, volumes or secrets there.
3. Give each environment that runs it its values in `environments/<env>/<group>.override.yaml`, and `name: !reset null`
   in the environments that do not. A new group needs an `include` entry in each environment that runs it.
4. Declare the networks, volumes and secrets in the environment's `compose.yaml`; list the files each secret reads.
5. Run `docker compose config` for the environment and `python3 deploy/environments/staging/generate-coolify.py`.
6. Describe it in this file's group table.

## Development

There is no local laptop stack. Development runs against staging, which Coolify deploys from
[environments/staging](environments/staging/README.md). Each service's folder under `services/` holds the compose
file and guide that staging reuses.

The browser end-to-end tests run against [environments/chatbrowser](environments/chatbrowser/up.sh), a separate stack
that makes its own secrets in `environments/chatbrowser/secrets` (ignored by git). Its `new-secrets.sh` creates only the
files that are missing and prints no value. The tests that need only Postgres, Valkey and RustFS use the
disposable services in the root `compose.yaml`.

## Run the real-PDS check

From the repository root, `bun run check` runs the standard product checks and unit/integration tests using
the disposable services in the root `compose.yaml`. That stack does not include a PDS. The separate
[`check:pds` scenario](environments/chatbrowser/space-copy.check.ts) verifies key-copy storage, replacement
and removal in a member's private space against a real PDS. [`spaces.check.ts`](../apps/api/src/libs/atproto/spaces.check.ts)
and [`space-reader.check.ts`](../apps/api/src/libs/atproto/space-reader.check.ts) verify the space behaviour Unset relies on ([docs/protocol/spaces.md](../docs/protocol/spaces.md)).
[`new-card-race.check.ts`](../apps/api/src/libs/atproto/new-card-race.check.ts) sends two creates at one record key
together, to the repo and to the personal space, and expects one card. A passing root check
verifies none of them.

Run it after owner-authorized setup of the [chat browser environment](environments/chatbrowser/compose.yaml),
including its PDS/PLC services, TLS proxy, lexicon bootstrap and an API image built from the current checkout.
The `pds-setup` service supplies the existing PDS admin credential and trusted CA on the environment's `pds`
network. The scenario creates a test account there. From `deploy/environments/chatbrowser`:

```sh
UNSET_COMMIT="$(git rev-parse HEAD)" docker compose run --rm -T --entrypoint bun \
  -v "$PWD/space-copy.check.ts:/app/deploy/environments/chatbrowser/space-copy.check.ts:ro" \
  -w /app pds-setup test ./deploy/environments/chatbrowser/space-copy.check.ts
UNSET_COMMIT="$(git rev-parse HEAD)" docker compose run --rm -T --entrypoint bun \
  -w /app pds-setup test ./apps/api/src/libs/atproto/spaces.check.ts \
    ./apps/api/src/libs/atproto/space-reader.check.ts \
    ./apps/api/src/libs/atproto/pds-contract.check.ts ./apps/api/src/libs/atproto/new-card-race.check.ts \
    ./apps/api/src/wiring/bookmarks.check.ts
```

This runs the files of the root `check:pds` script directly inside the API image, all but
[`plugin-spaces.check.ts`](../apps/api/src/wiring/plugin-spaces.check.ts).
Use the native test runner here: Bun 1.5.0 package-script execution reports `MissingShell` in the distroless
image, including with `--shell=bun`.
The check fails if its required environment is unavailable. It does not provision that environment or skip its
assertions. Record its result separately from the root checks.

`.github/workflows/full-stack.yml` puts up this environment with `up.sh` on the images published for its commit
([staging-published-images.sh](../.github/scripts/staging-published-images.sh) fetches and checks them, and
`CHATBROWSER_BUILD=0` keeps `up.sh` from building its own), runs web's Playwright suites (`bun run e2e`)
and both commands above on every push to `staging` and nightly at 04:41 UTC, and keeps the results for 7 days when it
fails. It does not run on pull requests (decision 8).

## Production gate

Every production deploy starts with
[`require-full-stack-green.sh`](../.github/scripts/require-full-stack-green.sh) on the commit being deployed:

```sh
.github/scripts/require-full-stack-green.sh "$(git rev-parse HEAD)"
```

It passes only when the newest [`full-stack.yml`](../.github/workflows/full-stack.yml) run on `staging` for that
exact commit finished green. No run, a run still going, or a red or cancelled newest run stops the deploy, and there
is no override: fix the failure on staging and let the suite pass again. Staging deploys do not use it.
It reads through `gh api`, so `GH_TOKEN` must hold a token with `actions: read` on `unset-sh/unset` (in a workflow,
`permissions: actions: read` and `GH_TOKEN: ${{ github.token }}`).

## Run web on this machine

Web binds to `127.0.0.1` by default. For local server development, build web and use its direct loopback URL:

```sh
UNSET_ENV=dev ORIGIN=http://localhost:3000 HTTP_ALLOWED_HOSTS=localhost,127.0.0.1 LISTEN_PORT=3000 \
TRUSTED_PROXY_MODE=socket \
bun apps/web/server.ts   # plus web's other settings (apps/web/docs/site/running.md)
```

Set the API's `WEB_ORIGIN` to the same `http://localhost:3000`. Use `localhost`, not `127.0.0.1`: a passkey's relying
party must be a domain, and browsers refuse an IP address. In dev the API's OAuth client is atproto's loopback client,
whose callback may not name `localhost`, so the API registers `http://127.0.0.1:3000/auth/callback` and web sends any
request on `127.0.0.1` on to the same path on `localhost` (`apps/api/src/config.ts` `oauthRedirectUri`, web's
`loopbackAlias`). An HTTPS origin needs a signing keyset and a public client metadata address. This HTTP setup is
for development only. Web keeps its `Secure`, `__Host-` cookies: sign-in and cookie-backed settings depend on the
browser allowing secure cookies on HTTP loopback, which is not portable across browsers. Do not remove those
cookie protections to make a browser accept this setup.

`socket` mode ignores `X-Forwarded-For` and every other forwarded address header. It retains site-wide and
per-member limits, and has no per-client IP limit. Sign-in is limited per browser by a cookie the server
mints and checks, with the shared sign-in ceiling as a backstop. It is also required behind a host proxy:
Docker Desktop can relay connections from unrelated containers as loopback, so trusting `127.0.0.1` would trust
those containers' forwarded claims too. A broad private-network CIDR is not a proxy identity either.

Inside the web image, `LISTEN_HOST=0.0.0.0` explicitly accepts connections on the container interface. Restrict
published ports to loopback for local use and put the container on a trusted private network behind its edge.
Use `header` mode only where network controls ensure that the configured proxy addresses belong exclusively to
the trusted edge, which replaces incoming forwarded headers.

## Adopting Podman, Quadlet, Ansible or OpenTofu

None of these is implemented in this repository. The machines of the
[K3s staging](environments/k3s-staging/README.md) are made with OpenTofu and set up with Ansible, in the private
infrastructure repositories. Before adopting one here:

- Podman adoption needs verification of rootless users/UIDs, volume permissions, networks, secrets and `include`. Quadlet/systemd additionally needs target-host startup/restart/reboot behavior; Compose validation proves none of these.
- Ansible changes require scoped inventory, pinned collections, idempotent tasks and recovery; check/diff can reveal secrets and cannot prove safe execution. OpenTofu work uses `tofu`, reviewed providers and a plan; state/saved plans may contain secrets and do not authorize apply.

## Plugin store

`deploy/services/unset/plugin-store/publish.ts` publishes one plugin package into the package store (RustFS bucket
`plugin-packages`). The package is the manifest and the two files it names, `backend` (one bundled ES module) and `ui`;
nothing else in the folder is published. With `--print` it only prints the id, so the id can be read from a checkout.
Staging runs it as the plugin image's one-shot service (`compose.yaml`), with that image's `/plugin` as the folder and
the publisher key (`PLUGIN_STORE_ACCESS_KEY_FILE`, `PLUGIN_STORE_SECRET_KEY_FILE`), whose policy is put and get on this
bucket only. Nothing here is trusted: the API reads a file only when its bytes hash to the name it asked by, so a wrong
upload can fail a package but never change one.

### Go back to an earlier image with plugins

Which package of a plugin may run is kept in the database, not in the image
([Approving a plugin](../docs/plugins.md#approving-a-plugin-and-switching-it-off-for-everyone)). An image that reads it runs
no other package, however old the image is. An API built before that rule cannot be held to it: it reads neither the
approval nor the switch, and offers whatever its `PLUGIN_PACKAGES` names, also a version that was replaced or switched
off for a fault. It also reads keys and settings that a later release may have taken away. So the two never run together,
and the older one offers no plugin:

- **On K3s** `deploy.sh` does this, in both directions: it stops every running copy before it changes anything, and gives
  a release from before approvals an empty `PLUGIN_PACKAGES`. Use today's `deploy.sh` for it, not that release's own.
- **On the Compose staging** do it by hand. Stop `api` and wait until it is gone, empty `PLUGIN_PACKAGES` in the Compose file of the older
  release, then deploy it. On the way forward stop the older `api` first as well.

Once a build with the rule runs again, the approvals and switches made before hold again by themselves.

### An API that does not know unconfirmed records

The indexer marks a record that may be deleted as `unconfirmed`, and every read of the index leaves it out
([libs.md](../apps/api/docs/libs.md)). An API built before that does not know the mark and shows the record. So no such
API may run beside an indexer that marks, nor find a marked row. A deployment starts the API and the indexer in no
certain order, so do this by hand:

- **Forwards:** stop the API and wait until it is gone, then deploy.
- **Back:** stop the API and the indexer and wait until both are gone. Delete the marked rows as `migrator`, the owner of the
  index, and only then deploy the older release:

  ```sql
  DELETE FROM appview.record WHERE unconfirmed;
  ```

  The older indexer has no such rule: what Tap sends it late is shown again.

On K3s stop them with `./cluster.sh kubectl -n unset delete deployment/api deployment/indexer --cascade=foreground --wait`
(the first alone on the way forward). `deploy.sh` stops the API by itself only when its plugins or locks are of another
kind, and the indexer with it only for a new `unset.sh/schema`. On Compose stop the services `api` and `indexer`.

A new system starts with an empty index and this release, so there is nothing from an earlier one to mark or to repair.
