# Run staging on the homelab VM

This page describes what this commit deploys, which can be ahead of what runs on staging: the last run of
`Deploy to Staging` names the commit that runs. The indexer stays until its row lands
([what changes, and when](../../../docs/current-status.md#rules-that-are-changing)).

This environment runs web/API, the chat door and policy Synapse, dedicated chat storage, and a fresh public PDS
on VM646, an Ubuntu 24.04 LTS x86-64 VM, using Docker Engine
and Compose 2.24.4 or newer. Pangolin's separately managed connector runs on the same VM. The public
origin is `https://staging.unset.sh`. All app settings use `UNSET_ENV=prod`, which enables deployed TLS
requirements; `SEARCH_LISTING=off` keeps staging out of search indexes.

```text
Browser → HTTPS Pangolin → tunnel + HTTPS Traefik :8443 → private HTTP web :3000
                                                        web → mTLS API :8080
                                                        API → Postgres
PDS apex → HTTPS Pangolin → verified HTTPS Traefik :8444 → private HTTP PDS :2583
PDS handles → Pangolin TCP/TLS passthrough → Traefik :8444 (browser verifies VM646 certificate)
API → HTTPS Traefik :443 on pds-api (as staging.unset.ac) → private HTTP PDS :2583
```

The API reaches our own PDS inside the VM: on the `pds-api` network Traefik answers as
`staging.unset.ac` with the same certificate, and `INTERNAL_HOSTS` lets the API's egress guard accept that private
address for this one host. Out through the Pangolin gate and back cost about 50 ms per PDS call.

Only Traefik joins the connector network. Web, API and Postgres publish no host ports. The API has
an egress network for identity/PDS requests; Postgres stays on the private data network. Web uses
its documented in-memory rate limiter with `TRUSTED_PROXY_MODE=header`: it takes the visitor's address from
`X-Forwarded-For`, trusting only Traefik's fixed address on `web-edge` (a network holding only Traefik and web) and the
connector network. Pangolin replaces the header with the visitor's address and the connector appends its own (seen
2026-12-10: `<visitor>, 172.21.0.3`; a visitor's own header is dropped), so two hops are read. Sign-in (`POST /login` and
`GET /auth/callback`) is limited per browser by the `__Host-login_attempt` cookie, which web mints when the sign-in
form is opened and checks itself; a sign-in step without it is refused before any limit is spent. The shared sign-in
ceiling stays as a backstop. The cookie is not an identity, so Traefik also limits `/login` per visitor address: see
[the Traefik guide](traefik/README.md#limit-requests-per-client-address). Add shared TLS Valkey before scaling web: web outside dev and test needs
`rediss:`, and staging's Valkeys are plain `redis:`.
Chat uses `https://staging.unset.cc`. The PDS service and OAuth issuer remain `https://staging.unset.ac`;
new handles use `<name>.staging.unset.name`. `PDS_SERVICE_HANDLE_DOMAINS=.staging.unset.name` overrides the
pinned PDS's default handle suffix without changing its issuer or data. The existing `.staging.unset.ac`
account keeps its route and wildcard certificate alias, but identity resolution also requires the DNS bridge
below before deployment. This change does not rename accounts or reset invites.
The door authenticates to API with its own client certificate. Synapse, its dedicated Postgres, and RustFS
have isolated networks; private chat/media HTTP has no published port. RustFS has no console or egress.
PDS retains public PLC discovery and SSRF protection, with its own egress network.
Community DIDs are the exception: the group host makes each group's `did:plc` in staging's own test PLC directory
(`plc-directory`, with its own Postgres `plc-db` and volume `plc-data`), not on the public one. The API
and group host reach it as `http://plc:2582`, a small fall-through (`deploy/environments/staging/plc/overlay.ts`): reads try the
test directory first and then `https://plc.directory`, so members' DIDs and groups made before this change still
resolve; writes go to the test directory only and never to the public one. Members' DIDs stay on the public directory
(PDS, Ozone and Tap are unchanged). The image is `deploy/environments/staging/plc/Dockerfile` (`image-staging-plc.yml`); its digest
is pinned in `compose.yaml` on the `plc-directory` service, like plugin-runner's, and is not one of the digests in
`staging.env`. The nightly backup ([backup/README.md](backup/README.md)) saves `plc-data`: it holds the groups' DID histories. No VM315 data is copied
or deleted. Its existing services remain available until the operator verifies and switches the edge routes.

The pinned RustFS deployment is a staging choice, not a final production-provider decision. The required
MinIO maintenance recheck on 2026-12-04 found its [official repository](https://github.com/minio/minio)
archived and explicitly unmaintained, so this change retains the existing pinned RustFS integration.

## Before first boot

The files prepare a deployment; they do not provision the VM, DNS, Pangolin or credentials. Alex supplies
staging secrets and certificates by hand, as required by this repository's rules.

- Review the environment configuration before merging it. Use the exact app commit that passed Linux CI,
  including HTTPS OAuth support and the session-boundary changes. The staging image workflows run
  after merge and produce `ghcr.io/unset-sh/staging/{api,web,chat-door,chat-server-policy,image-worker,personas}` by digest.
- Complete the registry's first-push repository-link/access/visibility setup described by
  [the pinned image workflow guide](https://github.com/unset-sh/tooling/blob/b779ee50512ff9d93559a664b9d755116171d85c/docs/build-staging-images.md).
  A private package needs a read-only pull credential on the VM, supplied by Alex.
- Resolve the [Pangolin upstream certificate-verification prerequisite](traefik/README.md#connect-pangolin-with-certificate-verification).
  Pangolin 1.25.3's custom SNI option alone disables verification. Do not open traffic until the effective
  transport checks both the certificate chain and `staging.unset.sh` name.
- Point `staging.unset.sh` at the existing Pangolin public edge. Its browser-facing certificate is managed
  by Pangolin. Traefik obtains a separate Let's Encrypt certificate using deSEC DNS-01 for the upstream hop.

Copy `staging.env.example` to `staging.env` and fill in its non-secret values. The file is ignored by Git.
`API_IMAGE_DIGEST`, `WEB_IMAGE_DIGEST`, `CHAT_DOOR_IMAGE_DIGEST`, `SYNAPSE_IMAGE_DIGEST`,
`IMAGE_WORKER_IMAGE_DIGEST` and `PERSONAS_IMAGE_DIGEST` contain only the 64 hex characters after `sha256:`. Record the correct service for
each output; all six must be built
from the same reviewed source SHA set as `UNSET_COMMIT`.

Verify each image before pulling it into the running environment. Replace the placeholders with the
chosen image reference, source SHA and the caller's pinned tooling revision; every application image needs a check:

```sh
gh attestation verify oci://ghcr.io/unset-sh/staging/APP@sha256:IMAGE_DIGEST \
  --repo unset-sh/unset \
  --signer-workflow unset-sh/tooling/.github/workflows/image-staging.yml \
  --signer-digest b779ee50512ff9d93559a664b9d755116171d85c \
  --source-ref refs/heads/staging \
  --source-digest SOURCE_COMMIT \
  --deny-self-hosted-runners
```

`Deploy to Staging` makes the same check itself, for every image of ours it starts
([staging-verify-release.sh](../../../.github/scripts/staging-verify-release.sh)). Three images are not in `staging.env`
because they change rarely: `plc`, `plugin-hello` and `plugin-runner` are pinned by digest in the Compose files, and
[pinned-images.json](pinned-images.json) records the commit each was built from. The deploy stops when a pinned image
was built from another commit, has no record, or is named by a tag.

To move one of these pins:

1. Open the image's workflow run (`image-staging-<name>.yml`) for the staging commit you want. Its last job is named
   `pushed sha256:…`.
2. Put that digest in the service's `image:` line and run `bun run coolify:generate`.
3. In `pinned-images.json`, replace the image's line with the new reference and that commit's full SHA.

Use Docker's supported Engine/Compose packages for Ubuntu. From the repository root, define a convenience
function for the following commands. It passes configuration filenames only, never secret contents:

```sh
dc() {
  docker compose --env-file deploy/environments/staging/staging.env \
    -f deploy/environments/staging/compose.yaml "$@"
}
docker network create --subnet 172.21.0.0/16 unset-staging-connector
dc config --quiet
```

Create the connector network only if absent, with the subnet that `forwardedheaders.trustedips` in `compose.yaml` and `ClientIP` in `traefik/pds.yaml` name (see [Traefik](traefik/README.md)); if it exists with another subnet, change those two instead. Attach the owner-managed Newt or supported Pangolin site
connector to that network persistently in its own configuration; never attach it to `app`, `data` or `edge`.
The connector and Traefik need outbound connectivity. No router port-forward to the VM is needed for
Traefik's DNS-01 challenge.

## Prepare secret files and certificates

`STAGING_SECRETS_DIR` defaults in the example to `/etc/unset/staging/secrets`. Keep that host directory
restricted to the operator; mount only the files a service needs. Compose file-backed secrets retain host
file permissions, so provision files readable by each container's UID. API, web and migration run
as 65532; chat-door also uses 65532, Synapse 991, RustFS/media-account 10001, PDS 1000, and Traefik 65534. Check the pinned infrastructure images' runtime UIDs when provisioning
their files.
Do not put secrets in `staging.env`, shell arguments, Compose values or captured logs.

| File in the secret directory                                          | Consumer and content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres-password`                                                   | Postgres superuser password                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pg-migrator-password`                                                | Product database owner's password, at least 16 bytes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pg-backend-password`, `pg-backend-auth-password`, `pg-door-password` | Separate runtime-role passwords (`pg-door-password`: the chat door); printable ASCII, at least 16 bytes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pg-indexer-password`                                                 | Indexer runtime-role password; printable ASCII, at least 16 bytes; required by product migration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `better-auth-secret`                                                  | Application-session signing secret, at least 32 bytes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `seal-keyring.json`                                                   | Sealing keyring accepted by the [seal keyring parser](../../../packages/seal/src/keyring.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `atproto-oauth-keyset.json`                                           | API-only private JWKS for confidential OAuth; unique `kid`, active ES256/P-256 key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `api.crt`, `api.key`                                                  | API server certificate/key, DNS SAN `api`, server-auth usage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `server-ca.crt`                                                       | CA trusted by web and the door for the API server certificate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `web.crt`, `web.key`                                                  | Web's separate client certificate/key, client-auth usage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `client-ca.crt`                                                       | CA trusted by API for web and door client certificates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `desec-token`                                                         | Restricted DNS-01 credential, read by Traefik through `DESEC_TOKEN_FILE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `valkey-password`, `valkey.conf`                                      | Cache Valkey (`valkey`: picture drafts, check verdicts and notification-settings copies) password for the API (at least 32 bytes); `valkey.conf` has `requirepass` with the same value, plus `maxmemory 192mb` (container limit is 256m)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `valkey-queue.conf`, `valkey-queue-api-password`                      | Queue Valkey (`valkey-queue`: background jobs, running places, limits, daily counts and report-once claims, append-only file on `valkey-queue-data`). A password of at least 32 bytes, different from `valkey-password`. `valkey-queue.conf` holds `maxmemory 192mb`, `user default off` and `user api on #<sha256 of the API password> ~* &* +@all`; once web shares its rate limits there (`VALKEY_USER=web`), also `user web on #<sha256 of web's password> ~rl:* resetchannels -@all +hello +eval +time +hmget +hset +pexpire`: every bucket key starts with `rl:`, and these are the commands of the limits' script and of its connection (hash with `printf %s "$pw" \ | sha256sum`) |
| `image-worker.crt`, `image-worker.key`                                | Image worker server certificate/key, DNS SAN `image-worker`, server-auth usage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `image-worker-ca.crt`                                                 | Dedicated CA that signs only `image-worker.crt`; API trusts it as `IMAGE_WORKER_CA`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Chat and PDS additionally require these files in the same restricted directory:

| Files                                                                                                          | Content and consumer                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `door.crt`, `door.key`                                                                                         | Separate client-auth identity for chat-door, signed by the existing client CA                                                                                             |
| `door-seal-keyring.json`                                                                                       | Separate door seal keyring using the same schema as `seal-keyring.json`                                                                                                   |
| `chat-ticket-signing-key`, `chat-erase-signing-key`                                                            | Ed25519 PKCS #8 PEM private keys; API only                                                                                                                                |
| `chat-door-signing-key`                                                                                        | Ed25519 PKCS #8 PEM private key; door only                                                                                                                                |
| `chat-ticket-public-key`, `chat-door-public-key`, `chat-erase-public-key`                                      | Corresponding raw Ed25519 public keys as unpadded base64url; mounted as Synapse configs                                                                                   |
| `synapse-signing-key`                                                                                          | `ed25519 a_staging BASE64_SEED` line, with a random 32-byte seed encoded as unpadded standard base64                                                                      |
| `synapse-macaroon-secret-key`, `synapse-form-secret`                                                           | Independent random secrets for Synapse                                                                                                                                    |
| `synapse-db-password`, `synapse-database.yaml`                                                                 | Matching password and Synapse `database` config below                                                                                                                     |
| `rustfs-access-key`, `rustfs-secret-key`                                                                       | Root credentials, only RustFS and its one-shot account provisioner                                                                                                        |
| `synapse-media-access-key`, `synapse-media-secret-key`, `synapse-media-credentials`                            | Dedicated media writer credentials and matching AWS shared credentials INI for Synapse                                                                                    |
| `synapse-media-deleter-access-key`, `synapse-media-deleter-secret-key`                                         | Dedicated API delete-only credentials; provisioner applies the restricted policy                                                                                          |
| `plugin-packages-reader-access-key`, `plugin-packages-reader-secret-key`                                       | API read-only key to the plugin package store; `plugin-store-account` applies its policy                                                                                  |
| `plugin-packages-publisher-access-key`, `plugin-packages-publisher-secret-key`                                 | Publishers' put-and-get key to the plugin package store, for the one-shot plugin services                                                                                 |
| `plugin-data-api-access-key`, `plugin-data-api-secret-key`                                                     | API key to plugins' stored values (bucket `plugin-data`); `plugin-store-account` applies its policy                                                                       |
| `pds-jwt-secret`, `pds-admin-password`                                                                         | Independent random 32-byte hex secrets                                                                                                                                    |
| `tap-admin-password`                                                                                           | Tap's admin password: 64 hex characters (`openssl rand -hex 32`), then nothing, LF or CRLF; Tap and the indexer refuse to start with anything else. Readable by UID 65532 |
| `plc-db-password`                                                                                              | Password of the test PLC directory's own Postgres (`plc-db`, role `plc`); the directory reads it too                                                                      |
| `pds-plc-rotation-key`                                                                                         | Valid secp256k1 private scalar, 64 hex characters; PDS only                                                                                                               |
| `ozone-signing-key`                                                                                            | Ozone's labeler key: a secp256k1 private scalar, 64 hex characters; Ozone only (UID 1000)                                                                                 |
| `ozone-admin-password`, `ozone-db-password`                                                                    | Independent random secrets: Ozone's admin password, and its database's (Ozone and `ozone-db`)                                                                             |
| `service-signing-key`                                                                                          | unset's own `#atproto` key (`did:web:staging.unset.sh`): secp256k1 scalar, 64 hex characters; API only                                                                    |
| `space-notify-key`                                                                                             | At least 32 random bytes as text: the API derives members' inbox notification tokens                                                                                      |
| `personas-maya-mcp-token`, `personas-kenji-mcp-token`, `personas-amara-mcp-token`, `personas-jordan-mcp-token` | One tester's bearer token for `/mcp`: at least 32 random bytes as text, a different one per file, readable by UID 65532 (see Testers)                                     |

How to rotate each of these is in "Rotate keys and certificates" below.

The public ticket and door key values also populate `CHAT_TICKET_PUBLIC_KEY` and `CHAT_DOOR_PUBLIC_KEY`
in Coolify. These are public settings, never private keys. The Synapse database file has this shape, with
its password matching `synapse-db-password`:

```yaml
database:
  name: psycopg2
  args:
    host: synapse-db
    dbname: synapse
    user: synapse
    password: PASSWORD
    sslmode: disable
```

`synapse-media-credentials` uses `[default]`, `aws_access_key_id` and `aws_secret_access_key`, matching the
writer key files. The idempotent `synapse-media-account` one-shot applies the writer and delete-only policies before
Synapse starts; recreating the one-shot reapplies them. Keep all signing keys, media credentials, PDS secrets and
volumes together in protected backups; replacing them is not a restart or rollback procedure.

Before deploying the `.name`-only handle setting, publish a DNS TXT bridge for the existing account:
`_atproto.<existing-handle>` must contain `did=<existingDID>`. Verify that exact mapping through public DNS
and verify the DID document still claims the existing handle in `alsoKnownAs` (`at://<existing-handle>`).
Do not deploy this setting until both checks pass. Use the account's existing DID; do not create a new
identity, change its handle, reset its invite, or overwrite an unexpected TXT record.

The pinned PDS 0.6.0 uses the same domain list for signup choices and HTTP `/.well-known/atproto-did`
discovery. Removing `.staging.unset.ac` from that list makes old-domain HTTP discovery return 404, even
though the old host still routes to PDS. Retaining its route/certificate alone does not preserve identity;
the publicly verified DNS TXT bridge does. PDS XRPC `resolveHandle` still finds an existing local account,
but that is not a substitute for the external DNS/DID checks.

Before public cutover, verify DNS for `staging.unset.cc`, `staging.unset.ac`, `*.staging.unset.name` and the
retained `*.staging.unset.ac` alias. Verify DNS-01 permission and compatible CAA records for each zone,
including `unset.name`, and Pangolin's verified upstream TLS. The PDS certificate covers the issuer and both
handle wildcards and is requested explicitly. The PDS is reached only on `pdssecure` (`:8444` inside the connector network); the issuer's own name goes on from there to a loopback listener, and handle names answer only `/.well-known/atproto-did` (see [the Traefik guide](traefik/README.md#limit-requests-per-client-address)).
Its apex Pangolin HTTPS resource verifies the upstream certificate chain and `staging.unset.ac` name;
the gate Traefik TCP passthrough route passes the original TLS bytes through the raw tunnel to that same listener, so the
browser verifies Traefik's wildcard certificate for the requested handle domain. No host port is published. Web and chat remain on
`websecure` (`:8443`), the sole default entrypoint for the generated Matrix routers. Keeping these listeners
separate prevents a wildcard PDS connection with a different HTTP Host from reaching web/chat routes.
Verify those cross-host requests are rejected before cutover. Check public `com.atproto.server.describeServer`
advertises only `.staging.unset.name`, issuer discovery remains `https://staging.unset.ac`, and existing `.ac`
handle resolution still succeeds. Add the `.name` gate passthrough route before offering new handles; retain
the old route until existing handles have been separately migrated. Do not set `PDS_LEXICON_AUTHORITY_DID`: the API requests explicit space scopes
supported by the pinned PDS, without unpublished lexicon-authority records. Create tester accounts only
through the operator's invite/admin procedure after public discovery works.

Provision the internal certificates with your existing PKI procedure and renew them before expiry.
The image worker accepts callers whose certificate chains to `server-ca.crt`, and the API presents `api.crt`
as its client certificate there, so `api.crt` needs both server-auth and client-auth extended key usage.
Traefik's Let's Encrypt certificate does not replace these mTLS and internal-service certificates.
Postgres uses plain TCP only within the isolated Compose data network, as allowed by the API's service-name contract.

Follow [Configure staging TLS](traefik/README.md) for the deSEC token, ACME contact, persistent state
permissions, initial test issuance and trusted Let's Encrypt issuance. Keep ACME account/certificate state
and the application sealing keyring in restricted backups; do not recreate them during routine updates.

## Initialize and start

The Postgres init scripts run only on an empty data volume. `init-app.sh` creates the `unset`
database, which `migrator` owns. It reads the role password from the secret file and sends
PostgreSQL a SCRAM-SHA-256 verifier in the form `scramVerifier()` builds
(`packages/db/src/roles.ts`), so the cleartext is not in the statement. Reusing an old
volume does not run newly added init scripts.
Inspect an existing deployment and use an explicit reviewed migration procedure; never erase its volume
to make first-boot instructions apply.

The script also takes advisory locks from every login that needs none, and large objects from all. A database from before
that keeps the API from starting (`rights_open`), as staging has a known-abuse list. Before the update, run once:

```sh
dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d unset < deploy/services/postgres/close-public-rights.sql
```

From the repository root, with `dc` defined above and the approved image references in `staging.env`:

```sh
dc pull
dc up -d postgres
dc run --rm migrate
dc up -d
dc ps
```

Migration must exit zero before continuing. `up` also enforces the migration dependency: a new/recreated
migration service may run again, which the migration CLI supports. Its credentials remain separate from
both runtime roles, whose passwords it synchronizes after successful migrations. Do not rotate a role password while
an old and a new `migrate` can overlap (a deploy or rollback in progress): an image from before 2026-12-22 sets the
passwords after releasing the migration lock, and even under the lock the run that comes last wins, so an old secret
file can overwrite the new one. Let every `migrate` finish, rotate, then run it once with the new files. API must become healthy
before web starts, then web before Traefik. `dc logs api` should show `graph.sync_done` and
`page.sync_done` soon after a start. The API and the indexer read which migrations are applied before they start, and exit 1 with `database.schema_refused` if one is missing. Investigate a failed dependency before opening traffic.

Create the Pangolin HTTPS resource only with the verified upstream transport described in the TLS guide.
Its target is `traefik:8443`, with Host and certificate name `staging.unset.sh`. Allow anonymous access to
the exact `/oauth-client-metadata.json`, `/.well-known/did.json` and `/.well-known/atproto-did` paths so authorization
servers, the group host and Ozone can fetch them with HTTP 200 and no redirect. They hold public keys, names and addresses only. Other paths may retain Pangolin authentication. The callback is
the browser route `/auth/callback`; test expiry/re-authentication preserving the callback query and nonce
before relying on that gate. Do not require public client certificates on the metadata hostname.

## Deploy through Coolify

Before the first deploy of a commit with a queue Valkey user of the API's own: create `valkey-queue.conf` and
`valkey-queue-api-password` as the secrets table describes. The queue keeps its append-only file; only the password
changes.

Web's queue user needs only the rights in the secrets table. If its line in `valkey-queue.conf` still ends in
`+@all -@dangerous`, replace the part after the hash and restart `valkey-queue`, in any order with a deploy: the limits'
script is the same.

Before the first deploy of a commit that includes the Valkey memory cap: an existing `valkey.conf` secret lacks
`maxmemory 192mb`. Alex appends it to that file on the VM, then restarts Valkey (it loses its short-lived data on
restart). Until then Valkey has no cap and the 256m container limit OOM-kills it when full. The cache's eviction
policy comes from the compose command (`allkeys-lru`), so `valkey.conf` needs only `requirepass` and `maxmemory`.

When the deploy moves new members' daily counts and report-once claims to the queue Valkey, nothing changes on the VM:
the API's queue user (`~* &* +@all`) already covers the new keys. At the switch, daily counts start over once, and a
report sent just before the deploy can be forwarded twice.

The first deploy with both Valkeys on 9.2.2 needs nothing on the VM. The queue reads the file 9.0.9 left, and the API's
queue user already covers BullMQ's keys (`bull:*`). The cache keeps nothing on disk, so restarting it only loses picture
drafts, which members upload again. The day's draft count moves to the queue Valkey and starts over once.

From this version on the API counts its limits with a command the queue has only since 9.2, so the order matters:

- **Upgrading: the queue first, then the API.** An older API works with a queue on 9.2.2. One Coolify deploy replaces
  both, in no fixed order: an API that reaches the old queue answers 503 on `/health`, although that queue answers, and
  becomes healthy by itself once the new one is there. If it stays at 503 while `valkey-queue` is healthy, look at the
  version `valkey-server --version` prints inside `valkey-queue`. When web was not started because the API took too
  long, deploy again.
- **Going back to a commit with the queue on 9.0.9: the API first, then the queue.** 9.0.9 cannot read a file that 9.2.2
  has rewritten ("Can't handle RDB format version") and does not start.
  1. Stop `api`, and `plugin-worker` where that commit still runs one, so nothing counts or queues any more.
  2. Stop `valkey-queue` and empty the `valkey-queue-data` volume. Plugin events still waiting are lost, daily counts start
     over, and the jobs come back from Postgres.
  3. Deploy the older commit.

A commit whose queue is already on 9.2.2 needs none of this, in either direction. The cache's version does not matter to
the API's limits.

Use the native Coolify **Deploy** action for the complete stack. Before deploying, set its source commit
(`git_commit_sha`) and `UNSET_COMMIT` to the reviewed full SHA, and set the six image digests built and
attested for that same SHA. Configure these values together; do not mix old chat images with a new API.
A deployment reuses existing storage and runs the required one-shot migrations/media account setup.

The GitHub `Deploy to Staging` workflow does this: it picks the newest staging commit whose ci and six
staging image builds passed (`API`, `WEB`, `CHAT_DOOR`, `SYNAPSE`, `IMAGE_WORKER` and `PERSONAS`), verifies each image's
attestation for that commit and the pinned images' for theirs, writes the commit and the digests into Coolify and
deploys. An older commit from when the indexer had an image of its own has a seventh, which must be typed in
with the other six when that commit is given with its digests. It refuses a commit whose image
workflow ran more than once and pushed different digests, since nothing says which one was tested: deploy a newer
commit, or give that commit as `ref` with every digest typed in. A typed-in digest must be one that a successful run
of that commit pushed.

Before it changes anything, the job summary records a rollback line: the commit and image digests Coolify held until
then, as the `ref` and digest inputs of `Deploy to Staging` that put them back. If the previous deploy failed, those may
not be what was running. The line brings back the app alone, not the database or Tap, so use it only as
[Going back to an older image](#going-back-to-an-older-image) allows. After Coolify finishes, it waits up to three minutes for
`/health` to answer `ok`, for the web build just deployed, and for `oauth-client-metadata.json` to name itself as
`client_id` (web reaching the API), and fails if any does not. Then it checks the edge
([staging-edge-check.sh](../../../.github/scripts/staging-edge-check.sh)): staging.unset.sh sends exactly
`max-age=86400; includeSubDomains`, the PDS a one-day HSTS, staging.unset.cc any max-age, none of them `preload`, and
robots.txt refuses every crawler. Web builds its header from `HSTS_MAX_AGE_S`, `HSTS_INCLUDE_SUBDOMAINS` and
`HSTS_PRELOAD` (server-kit's `hstsHeader`); the chat door moves to them on the `chat` branch, and the check then
expects the one-day value on staging.unset.cc too. Staging keeps the defaults, and Traefik's `pds-headers` and
`ozone-headers` match them. Production sets `63072000`, `true`, `true` there and `stsPreload: true` in Traefik, and
its domains go on the HSTS preload list only at launch, once every name under them serves HTTPS. The plugin runner and group host stay pinned in `compose.yaml`. Native Coolify
does not require a GitHub deployment API token. This setup targets Coolify 4.7.10; successful configuration
validation still needs the checks in [Verify and recover](#verify-and-recover).

Coolify's YAML loader rejects the `!override` tags in the canonical [compose.yaml](compose.yaml), even in
raw mode. Use the generated [compose.coolify.yaml](compose.coolify.yaml), which resolves `extends` and
Compose overrides before Coolify reads it. Edit the canonical configuration, then regenerate and check
its adapter from the repository root:

```sh
python3 deploy/environments/staging/generate-coolify.py
python3 deploy/environments/staging/generate-coolify.py --check
```

The generator requires Python 3, Docker Compose and the repository-pinned Bun version on `PATH`.
It leaves environment references unresolved and
checks semantic equivalence, including bootstrap services. Commit the generated file alongside source
changes. Its repository bind mounts are relative to the repository root, where Coolify writes its working
`docker-compose.yaml`; it is not a replacement for the canonical file in the manual commands above.

Set these application options before loading the Compose file:

| Setting                         | Value                                               |
| ------------------------------- | --------------------------------------------------- |
| Build pack                      | Docker Compose                                      |
| Repository and branch           | This repository, `staging`                          |
| Base directory                  | `/`                                                 |
| Docker Compose location         | `/deploy/environments/staging/compose.coolify.yaml` |
| Raw Compose deployment          | On                                                  |
| Preserve repository             | On                                                  |
| Custom build and start commands | Leave unset                                         |

Raw mode preserves the reviewed networks and the `unset-staging` project name. **Preserve repository**
keeps the checked-in Postgres init scripts and service configuration available for bind mounts. The adapter explicitly retains the existing `unset-staging_postgres-data` volume name and staging
network names. Before the first deployment, inspect the loaded file and confirm these names, internal
network isolation and bind sources. Do not rename or remove the existing database volume to adopt Coolify.

Coolify's security validator also rejects environment-variable expressions in bind-mount sources.
Traefik therefore mounts the existing `/var/lib/unset-staging/acme-production-20261203` directory through
a concrete path in Compose. `ACME_STORAGE_DIR` no longer overrides it. Retain that directory and its
permissions; this change does not move or recreate the existing ACME account, certificates or private keys.

`migrate` sets `restart: "no"`. It must exit successfully before the services that depend on it
start; a successful exited migration container is expected. Provision `pg-indexer-password` before
deploying: the product migration synchronizes every role in its roster, and the `indexer` service (the API image
with `src/indexer.ts`, reading Tap) connects as that role.

Provision `tap-admin-password` before the first deploy that mounts it. Without the file neither Tap nor the indexer
starts. The same deploy adds the `pds-tap` network on 10.250.38.144/28: check first that no other Docker network on the
VM uses that range.

The first deploy that gives `images` an isolated gateway needs Docker Engine 28 or newer (VM646 runs 29.10.1; check
with `docker version`) and a recreated network: stop and remove `api` and `image-worker` first. Picture uploads are
down until both are up again. Coolify creates the network from the flattened file, so check on the VM what it made:

- `docker network inspect unset-staging_images`: `Internal` is true, `Options` has
  `com.docker.network.bridge.gateway_mode_ipv4: isolated`, and no `IPAM.Config` entry has a `Gateway`;
- `ip -4 addr show` shows no address of that bridge's subnet on the host;
- in the `image-worker` container, `df -h /tmp` shows 64M and `cat /sys/fs/cgroup/memory.swap.max` shows 0 (find the
  container with `docker ps --filter label=com.docker.compose.service=image-worker`);
- the container is `healthy`, and uploading one picture through the site succeeds, which shows that the API reaches it.

The first deploy with `smokescreen-tap` makes `tap-egress` internal, so Docker must remove and recreate that network:
stop `tap` first. Tap then fetches repos from `https://staging.unset.ac` through Smokescreen, so the VM's resolver must
answer that name with its public address; a private one is refused. Afterwards write a record from a staging account and
see it reach the index, and look in `smokescreen-tap`'s log for refused hosts.

Start `smokescreen-tap` before `tap` every time. `deploy/test/atproto` shows what Tap does without it, or without
plc.directory, which it reaches through it:

- While Tap keeps running, accounts it already read still arrive. A new account arrives after its next retry, which
  Tap makes after one minute, then two, and up to an hour apart.
- After a restart, or a day after it last looked an account up, Tap has no key to check that account's changes with. It
  logs `failed to parse operations`, drops them and moves on, and both containers stay healthy. The records arrive with
  the account's next change, once Tap can look it up again (it keeps a failure for two minutes).
- A deletion dropped that way never arrives: the record stays in our index
  ([indigo#1561](https://github.com/bluesky-social/indigo/issues/1561)).

The API can find both: with `PG_INDEXER_PASSWORD_FILE` it compares the index with the members' data servers at each start
and daily, and an account at once whose repo Tap read afresh. It removes what was deleted and has Tap read a repo again
of which something is missing ([libs](../../../apps/api/docs/libs.md)). These Compose files do not set it, so here nothing
does yet. That includes a Tap that is restarted before it saved its first cursor, as a new or restored one is until the first
write anyone makes: it reads on from now, so what was written while it was down is missing until that account's next
write, and what was deleted then stays. An older write that Tap sends after a newer delete needs no such setting: the API asks the member's data
server, and a card that may be deleted is not shown before that has answered.

Complete these prerequisites:

- **Variables in Coolify:** `UNSET_COMMIT`, the six image digests, `CHAT_TICKET_PUBLIC_KEY`,
  `CHAT_DOOR_PUBLIC_KEY`, `STAGING_SECRETS_DIR`, `ACME_EMAIL`, and `ACME_CA_SERVER` (optional). Compose refuses empty required values.
- **On VM646:** the secret/config files under `STAGING_SECRETS_DIR`, the existing persistent ACME
  directory, the `unset-staging-connector` network and connector, and read-only registry access when needed.
- **First boot only:** reuse the existing ACME
  directory. New chat/PDS named volumes are separate from the existing application database and VM315.
- **Edge:** retain the old chat/PDS routes until the new services pass readiness and trusted-TLS checks.
  Switch the two resources deliberately; do not move or delete the old storage during cutover.

## Testers (personas)

Four simulated members use staging in a browser steered by their Grok Bot: `personas-maya`, `personas-kenji`,
`personas-amara` and `personas-jordan` (`apps/personas`; the shared definition is in `deploy/environments/staging/unset.override.yaml`). Each runs
as UID 65532 with its own volume (`personas-<id>-state`, holding the account's password and recovery key, browser state
and memory), its own token file and the public name `tester-<id>.staging.unset.ac`. They join `personas-egress`
to reach staging's public sites and `personas` to be reached by Traefik, which answers only `/mcp` and `/health`
there (`traefik/personas.yaml`); they are on no data, app or PDS network.

- **DNS and Pangolin:** nothing new. `*.staging.unset.ac` already resolves to the Pangolin edge, which passes TLS through to
  `pdssecure`, and the PDS certificate's `*.staging.unset.ac` covers the names (the path of `ozone` and `groups`).
- **Secrets:** the four token files in the table above. Each is at least 32 random bytes of text (`openssl rand -hex 32`),
  readable by UID 65532. Give each Grok Bot its own token and no other.
- **Enrollment:** `pds-admin-password` is mounted only by the `personas-<id>-enroll` one-shots (profile `personas-enroll`,
  never started by `up`). They run as UID 65532, join only the `pds` network and reach the PDS at `http://pds:2583`. The
  file stays readable by its owner alone: let UID 65532 read it only for the length of an enrollment, then put it back.
  See [the app guide](../../../apps/personas/docs/personas.md#running-on-staging) for the command.
- **Limits:** 1 GiB, 0.5 CPU and 512 processes each (unmeasured), `/tmp` and `/dev/shm` as tmpfs, a read-only root.
- **Network ranges:** `personas` is 10.250.38.96/28 and `personas-egress` 10.250.38.80/28, beside the other fixed ranges.
  `searxng-proxy` is 10.250.38.112/28 and `smokescreen-egress` 10.250.38.128/28.
  10.250.38.64/28 is taken on the VM by the backup store's own network (`unset-backup_backup`).
  They overlap no subnet declared in `compose.yaml` or `compose.coolify.yaml`; verify at deploy that no other Docker
  network on the VM uses them.
- The Coolify copy (`compose.coolify.yaml`) carries the four testers and their `personas-enroll` one-shots.

## Invite codes

The staging PDS keeps `PDS_INVITE_REQUIRED: "true"`, so every sign-up needs a code. Traefik never routes
`createInviteCode` (see [traefik/pds.yaml](traefik/pds.yaml)), so issue one from inside the `pds` container on the
staging VM, with `dc` from [Before first boot](#before-first-boot). The admin password is read there from the
container's own secret file, so it never reaches the host's screen, shell history or process list:

```sh
dc exec -T pds node -e '
const password = require("fs").readFileSync("/run/secrets/pds_admin_password", "utf8").replace(/\n+$/, "");
fetch("http://127.0.0.1:2583/xrpc/com.atproto.server.createInviteCode", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    authorization: "Basic " + Buffer.from("admin:" + password).toString("base64"),
  },
  body: JSON.stringify({ useCount: 1 }),
}).then(async (response) => {
  console.log(await response.text());
  process.exitCode = response.ok ? 0 : 1;
});
'
```

The answer is `{"code":"..."}`; give that code to one tester. Raise `useCount` for a code several testers share.

## Moderation (Ozone)

`ozone` is unset's own moderation service ([Ozone](../../services/ozone/README.md)): members' reports land in its
queue and the API checks pictures against its labels. Its identity is `did:web:ozone.staging.unset.ac`; Ozone serves
that DID document itself, with its labeler key and endpoint, so no PLC account or operation is involved. Members'
PDSes forward reports to `https://ozone.staging.unset.ac`, which reaches Traefik's `pdssecure` listener through the
same `*.staging.unset.ac` passthrough as handles; the PDS accepts Ozone's takedowns because `PDS_MOD_SERVICE_DID`
names it.

Before the first deployment with Ozone, create `ozone-signing-key` (`openssl rand -hex 32`), `ozone-admin-password`
and `ozone-db-password` in `STAGING_SECRETS_DIR`, readable by UID 1000: Compose refuses to start without them.
Set `OZONE_ADMIN_DIDS` in Coolify to the DIDs of the staging accounts that moderate (comma-separated). They sign in
at `https://ozone.staging.unset.ac` with their staging account.

Ozone keeps a DID document for an hour, at most a day. After the first deployment of a commit that changes unset's own
(`apps/api/src/libs/atproto/service-identity.ts`), restart Ozone once, or reports in unset's own name wait that long:
`dc restart ozone`.

After deploying, check `https://ozone.staging.unset.ac/.well-known/did.json` names the labeler endpoint, report an
account from staging, and find the report in the queue.

## Verify and recover

Verify the trusted certificate through Pangolin and from the connector network, including explicit
rejection of a wrong-name or untrusted upstream certificate. Confirm the connector cannot reach API
or Postgres. Check anonymous metadata, sign-in, settings, logout and session restoration after a
restart. Confirm requests to `/`, `/robots.txt`, `/sitemap.xml` and `/sharing/unset.png` retain staging's
noindex behaviour. Test API rejection without web's client certificate and rejection of forged forwarded
client addresses. Restart the VM to confirm restart policies, data and ACME state persist.

Before an update, record source SHA, all six app digests (including `IMAGE_WORKER_IMAGE_DIGEST` and `PERSONAS_IMAGE_DIGEST`) and store/model IDs,
and run the backup by hand (`/opt/unset-backup/backup.sh`, [backup/README.md](backup/README.md)), which also runs
nightly. It covers the databases and the PDS, group host and RustFS data; the keys in `STAGING_SECRETS_DIR` stay
under the operator's own protected procedure. Keep schema, model and app versions
compatible; the session-expiry API change must precede its web update. Run migrations before replacing API,
then update web and confirm the same checks. Monitor readiness failures, authentication errors, migration
errors and certificate renewal failures; stop rollout on any critical-flow failure.

**Stop and remove the old graph worker before the new API starts**, on the update that takes the worker out of this
Compose file. Its work is a job inside the API now. Neither `up` nor a Coolify deploy promises to stop a service that has
left the file, or to do it first, so do it by hand on the VM. A worker from an image older than migration
`20261222090629_permission_facts` changes page levels without the page's lock and without telling Postgres, so it must
never run beside a newer API. A later one loses nothing beside it, but it gives up on a page after eight tries, and with
it the `backend` role runs out of connections during a rolling restart.

1. Stop and remove the running graph worker and check that none is left:

   ```sh
   docker stop $(docker ps -q --filter label=com.docker.compose.service=graph-worker)
   docker rm $(docker ps -aq --filter label=com.docker.compose.service=graph-worker)
   docker ps -a --filter label=com.docker.compose.service=graph-worker
   ```

2. Only when an older image has run since that migration, as after a rollback: stop the older API in the same way
   (`service=api`), then run the reset below. Both must be gone first, or they change levels behind it. The reset runs
   before this deployment's migrations and works on every schema since `20261222090629_permission_facts`.
3. Deploy. Migrations run first, then the new API starts. It looks at once at every page whose level is not
   confirmed or that the index does not have, and compares the others with their PDS.

**Stop every old API copy before the new one starts when the two take turns at a member's data in different ways.** The
API's name for its way is `unset.sh/member-locks` in [kubernetes.yaml](../../services/unset/kubernetes.yaml); compare it
between the running commit and the next (`git diff <running> <next> -- deploy/services/unset/kubernetes.yaml`). It is
new with migration `20261223000500_work_lease`, and an API from before that has none. Two copies that differ do not see
each other's turns ([0026](../../../docs/decisions/0026-long-work-holds-a-lease.md)), so both could change one page or
spend one refresh token at once. An API from before `inbox-choices` was in the name lists senders that the new one hides,
and leaves the member's row in `app.notification_choices` behind when it deletes their account
([0031](../../../docs/decisions/0031-the-inbox-reads-what-a-member-hides-from-postgres.md)). One from before
`notice-events` tells a member again of what they dismissed or what was taken back, and leaves their rows in
`app.notification_event` behind in the same way. Do the same when `unset.sh/schema` differs there: it
is the last migration that an API without it cannot run on, so no old copy may be there when the migrations run, and an
image from before it is not started again. For `20261224084000` that goes for the old indexer as well (`service=indexer`
below): it would leave the proof that a member wants one version of a card on another.
Coolify does not stop them for you, as the K3s environment's `deploy.sh` does. The site
answers with errors in between. Do it after step 1 above:

1. Stop and remove the old API and check that none is left:

   ```sh
   docker stop $(docker ps -q --filter label=com.docker.compose.service=api)
   docker rm $(docker ps -aq --filter label=com.docker.compose.service=api)
   docker ps -a --filter label=com.docker.compose.service=api
   ```

2. Deploy. Migrations run first, then the new API starts alone.

**`wide-keys` in that name** means the API's locks are on 64-bit numbers. An older copy asks for other numbers, so the
two would not wait for each other.

**`page-look` in that name** means the API saves a member's look in their page
([0032](../../../docs/decisions/0032-a-look-is-part-of-its-page.md)). An older copy left running saves it in a record of
its own, which nobody reads once the page has one, so that save is lost. Going back needs an image that reads both
places: an older one shows the default look for every look saved since.

Going back to an older image is the same, the other way round: stop the newer API first. Updates that keep the name need
none of this.

**Going back to an image that has a graph worker:** stop the newer API first, then deploy the older Compose file, which
starts the worker again. It goes on from the same rows, places and counts of failures. Two things wait for the next
release that has the job: copies a cut-off save still owes an audience (`app.page_unpublished`), and any page the older
worker gives up on after eight tries. Before going back, wait for both to be empty:

```sh
dc exec postgres psql -U postgres -d unset -c \
  "SELECT (SELECT count(*) FROM app.page_unpublished) AS unpublished, (SELECT count(*) FROM appview.page_change WHERE attempts > 0) AS failing"
```

The reset closes every member's page to others, members without a recorded level included, until the page job has read
the page again. Do it at a quiet hour with the PDSs reachable; how long a full pass takes has not been measured. Run it
as `migrator` on the `unset` database:

```sql
BEGIN;
INSERT INTO app.profile_level (did, visibility, verified, read_at)
SELECT did, 'owner-only', false, clock_timestamp() FROM app.member
ON CONFLICT (did) DO UPDATE
  SET visibility = excluded.visibility, verified = excluded.verified, read_at = excluded.read_at;
DELETE FROM app.profile_level l
WHERE NOT EXISTS (SELECT 1 FROM app.member m WHERE m.did = l.did)
  OR EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = l.did);
DELETE FROM appview.page_change c USING app.member m WHERE m.did = c.did;
INSERT INTO appview.page_change (did) SELECT did FROM app.member
ON CONFLICT (did) DO NOTHING;
COMMIT;
```

**Stop and remove the old plugin worker before the new API starts**, on the update that takes the worker out of this
Compose file. Plugins run for events as jobs inside the API now. By hand on the VM, for the same reason as above:

1. Merge the change. The API offers the Hello plugin from its own image (`PLUGIN_SOURCE=bundle`), so no pin or
   `PLUGIN_PACKAGES` decides its version. Members' installations and what it stored for them stay.
2. Stop and remove the running plugin worker and check that none is left. Events still in its stream are dropped:

   ```sh
   docker stop $(docker ps -q --filter label=com.docker.compose.service=plugin-worker)
   docker rm $(docker ps -aq --filter label=com.docker.compose.service=plugin-worker)
   docker ps -a --filter label=com.docker.compose.service=plugin-worker
   ```

3. Deploy, then [approve the plugin](../../../docs/plugins.md#approving-a-plugin-and-switching-it-off-for-everyone): until
   then it is off. The migration takes the hourly and daily grants out of the installations, then
   the new API starts. Its log shows neither `plugin.event_raise_failed` nor a `jobs.exhausted` for `plugin-event`.
4. When you will not go back, delete what only the worker used:
   - `plugin-worker.crt`, `plugin-worker.key`, `plugin-worker-signing-key`, `plugin-worker-public-key` and
     `valkey-queue-worker-password` in `STAGING_SECRETS_DIR`, and `PLUGIN_WORKER_PUBLIC_KEY` in Coolify;
   - the `user plugin-worker` line of `valkey-queue.conf`; then restart `valkey-queue`;
   - its keys, inside `valkey-queue`, authenticated with `valkey-queue-api-password`:

     ```sh
     for keys in plugin-events 'plugin-event:*' 'plugin-worker-*'; do
       valkey-cli --user api --scan --pattern "$keys" | xargs -r valkey-cli --user api del
     done
     ```

**Going back to an image that has a plugin worker** works while step 4 has not been done, and once
[OpenFGA is back](#take-openfga-away): stop the newer API, then deploy the older commit, which brings back the worker
and its own pins. Members' hourly and daily grants do not come back; Hello's hourly run waits until a member ticks it again.

**Switch plugins off** by unsetting `PLUGIN_RUNNER_URL` on `api`, and nothing else. The store's address and both keys
stay: a member's data export and the end of their account read and delete what plugins stored through them. Without the
`plugin-data-api` key, the export of a member with a plugin fails and their deletion waits until the key is back.

**Move the plugin runner's pin when the API needs a newer runner**: the number in `apps/plugin-runner/protocol-version`
is then above that of the pinned runner's commit. A runner that is too old answers every plugin call as unavailable, and
its new image can only be built from the staging branch, so the order is merge, build, pin, deploy:

1. Merge the change. Its push to staging builds the runner. `Deploy to Staging` refuses this commit and names both
   protocol numbers; what runs stays as it is.
2. Pin the image that push built ([To move one of these pins](#before-first-boot)) and merge that too.
3. Deploy the commit with the new pin. It replaces the API and the runner together. A rollback to an older commit brings
   back that commit's own pin.

### Take OpenFGA away

Postgres decides every permission. This Compose file has no OpenFGA any more, and the API sends it nothing. The
deployment that first brings it needs a short maintenance window, from step 3 to step 5: an API of the earlier release
writes every change to both stores, so with OpenFGA gone a member could not take a right back from a plugin.

Write down what steps 1 and 3 print, with the date and the commit. They are the only proof that nobody gains or loses
anything.

1. While the earlier release runs, let it compare with `AUTHZ_MODE=compare` for at least a day, then add up what it did.
   This shows only what somebody asked for: at most two comparisons run at once, and the rest are skipped.

   ```sh
   dc logs --no-log-prefix api | jq -Rrn '[inputs | fromjson? | select(.event | strings | startswith("authz."))]
     | group_by([.event, .kind, .reason])[] | "\(.[0].event) \(.[0].kind // "") \(.[0].reason // "") \(map(.count // 1) | add)"'
   ```

   Go on when `authz.compared` is far above `authz.compare_skipped` and every `authz.wider` and `authz.differs` is
   explained. A day without either proves nothing if little was compared.

2. Deploy the same release with `AUTHZ_MODE` left out, so that Postgres decides. Note its commit and the line the
   Deploy to Staging workflow prints for going back: this is the one release you may go back to.
3. Close staging for changes and let the API finish what is queued:

   ```sh
   dc stop web indexer
   dc exec postgres psql -U postgres -d unset -c \
     "SELECT (SELECT count(*) FROM appview.page_change) AS pages, (SELECT count(*) FROM app.erasure_pending) AS erasures"
   ```

   Go on when `erasures` is 0 and `pages` no longer falls. A page that stays belongs to a member whose PDS cannot be read
   or who has to sign in: it may show up below. Every deletion stays in `app.erasure_pending` for at least 15 minutes, also
   one that went well, and the API looks for those whose `next_at` has come only once an hour and each time it starts. So
   this can take more than an hour; `dc restart api`, once every `next_at` has passed, shortens it. Then stop the API too, so that nothing changes a permission, and compare:

   ```sh
   dc stop api
   dc run --rm --no-deps api src/libs/openfga/compare-cli.ts && echo "Equal: go on" || echo "Stop: do not switch"
   ```

   Do not leave this out. It runs the API's own image and settings, needs no shell in the image, and prints `{"missing":{},"extra":{}}` when both hold the
   same. After `Stop`, go on only when step 4 explains every row it counts; with `erasuresPending` or an error nothing was
   compared, so start the API again and repeat this step. To put the switch off, run `dc start api web indexer`.

   OpenFGA's store belongs to one database. If Postgres was replaced or restored from a backup since, the store still
   allows what the other database did, and this comparison counts it.

4. Explain every row it counts, in both directions. It prints numbers by relation. These two lists say whose they are. They
   hold members' DIDs, so keep them in a private folder and delete them afterwards:

   ```sh
   dc exec -T postgres psql -U postgres -d openfga -XAt > openfga.txt <<'SQL'
   SELECT concat_ws(' ', relation, object_type, replace(replace(object_id, '%3A', ':'), '%25', '%'),
     replace(replace(_user, '%3A', ':'), '%25', '%')) COLLATE "C" AS line
   FROM tuple WHERE store = (SELECT id FROM store WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 1) ORDER BY line;
   SQL
   dc exec -T postgres psql -U postgres -d unset -XAt > postgres.txt <<'SQL'
   WITH m AS (
     SELECT m.did, CASE WHEN l.verified THEN l.visibility ELSE 'owner-only' END AS level
     FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
     WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)
   )
   SELECT line COLLATE "C" AS line FROM (
     SELECT concat_ws(' ', 'owner', kind, did, 'member:' || did) AS line FROM m, unnest(ARRAY['profile', 'account']) AS kind
     UNION ALL SELECT concat_ws(' ', 'public_viewer profile', did, who) FROM m, unnest(ARRAY['member:*', 'visitor:*']) AS who
       WHERE level = 'public'
     UNION ALL SELECT concat_ws(' ', 'signed_in_viewer profile', did, 'member:*') FROM m WHERE level IN ('public', 'signed-in')
     UNION ALL SELECT concat_ws(' ', 'enabled installation', did || '/' || plugin, 'member:' || did)
       FROM app.plugin_installation WHERE enabled
     UNION ALL SELECT concat_ws(' ', 'granted_' || lower(regexp_replace(replace(replace(operation, 'sh.unset.plugin.', ''), '.', '_'),
           '([a-z])([A-Z])', '\1_\2', 'g')) || ' installation',
         did || '/' || plugin, 'member:' || did)
       FROM app.plugin_installation, jsonb_array_elements_text(operations) AS operation
   ) AS held ORDER BY line;
   SQL
   LC_ALL=C diff openfga.txt postgres.txt
   ```

   | Line                                        | What it means once OpenFGA is gone                                                                                                                                                                                                                                                   |
   | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `>`, in the count `missing`                 | Postgres allows it and OpenFGA did not. **A right somebody gains.** Check `granted_*` and `enabled` against what the member chose, and `public_viewer` and `signed_in_viewer` against the `visibility` of the page in their own repository.                                          |
   | `<`, in the count `extra`                   | OpenFGA allowed it and Postgres does not. A right somebody loses, or one that was taken back and is still in OpenFGA. An `owner` whom Postgres does not know is a person without an account here: their page, if its own record says public, opens to others, so find out who it is. |
   | `<` with `granted_event_hourly` or `_daily` | Allows nothing: no release has these operations any more. The only row that needs no further explanation.                                                                                                                                                                            |

   With any row left that you cannot explain, start the services again as they were (`dc start api indexer web`), correct
   it there and repeat from step 3. The same if it printed `erasuresPending`: it then compared nothing.

5. Deploy the release without OpenFGA, with web, indexer and API still stopped since the comparison. That ends the
   window. Then stop OpenFGA if its container is still there.
6. Keep the `openfga` database and its secrets until you will not go back. Set the date for that now and write it down with
   the results: no deletion of an account reaches that database any more, so until it is dropped it keeps the DID of
   everybody who had an account at the switch, also of those who delete it afterwards. On that date, by hand:
   - remove `OPENFGA_STORE_ID` and `OPENFGA_MODEL_ID` in Coolify and `staging.env`; and `openfga-db-password`,
     `openfga-config.yaml`, `openfga-key`, `openfga.crt`, `openfga.key` and `openfga-ca.crt` in `STAGING_SECRETS_DIR`;
   - take a [backup](backup/README.md) and restore it into an empty Postgres, to know that it is whole without the
     `openfga` database. Backups made before still hold that database, until they are pruned after about 5 weeks;
   - drop the `openfga` database, then the role of the same name. There is no going back after this. Deletions made since
     the switch are complete once the last backup that holds the database is pruned.

**Going back to the release with OpenFGA** means the one noted in step 2, no other. Its Compose file starts OpenFGA again
on the old database, with the settings and secrets that step 6 keeps.

- **Postgres must go on deciding.** Leave `AUTHZ_MODE` out. OpenFGA has missed every change since step 5, so with
  `openfga` or `compare` a plugin gets back a right its member took away, and a page opens again that was closed. The Deploy to
  Staging workflow refuses while Coolify says either.
- **`compare` and `openfga` stay forbidden** until OpenFGA holds the same as Postgres again and steps 3 and 4 show no
  row at all, in either direction. Nothing brings OpenFGA up to date by itself, and no tool for it exists.
- **One question still goes to OpenFGA** in that release, whatever the mode: may a public page be shown whose owner has
  no account here? It asks whether OpenFGA knows them as an owner. Old facts can only hide such a page, never open one,
  and with OpenFGA away the answer is 503.
- An image from before migration `20261222090629_permission_facts` lets OpenFGA alone decide and must not be started again.

### Going back to an older image

Never roll Tap back with the app. A Compose file from before `tap-admin-password` starts Tap without a password and
puts it back on `pds`; one from before `smokescreen-tap` lets it call any address again. Deploy the older app from a
commit that keeps today's `tap`, `smokescreen-tap`, `pds`, `tap-egress`, `pds-tap`, `tap-data` and `tap_admin_password`
definitions, and add `TAP_ADMIN_PASSWORD_FILE` and the secret to the older `indexer`. The separate
indexer image of `af8d07d0` already reads that variable. Without it that indexer starts and at first reports healthy
although Tap refuses it, so check that its log says `channel_open`.

An API image from before migration `20261223175101_grant_ends_kept` can't open a community grant moved with `sealed_as`,
and uses up its tries; it also asks nobody about members who were leaving, so their grants would stay. A new installation
starts empty and has neither; do not run both versions side by side on one that is not. Before restoring such an image:

1. Stop `web`, so nobody starts to leave or deletes an account, and leave `api` running.
2. Have those who were leaving cleared up now. Each is asked about once more, and one without an answer loses the grant:

   ```sh
   dc exec postgres psql -U postgres -d unset -c \
     "UPDATE app.group_grant SET leaving_since = least(leaving_since, now() - interval '7 days'), leave_check_at = now()
       WHERE leaving_since IS NOT NULL"
   ```

3. Count what is left, until both are 0. Grants moved as they were take up to 24 hours, unless the key that opens them
   is back:

   ```sh
   dc exec postgres psql -U postgres -d unset -c \
     "SELECT (SELECT count(*) FROM app.group_grant WHERE leaving_since IS NOT NULL) AS leaving,
             (SELECT count(*) FROM app.group_grant_end WHERE sealed_as IS NOT NULL) AS unopened"
   ```

Before restoring an API image from before migration `20261222102933_page_narrowing`, finish the changes to fewer people
that are under way. That image does not read `app.page_narrowing`, so it would show the public copy of a card whose
member was told it is hidden ([decision 0023](../../../docs/decisions/0023-a-pending-change-only-removes-access.md)):

1. Stop `web`, so no new change starts, and leave `api` running.
2. Make every change due, so the page job takes it within seconds:

   ```sh
   dc exec postgres psql -U postgres -d unset -c \
     "UPDATE app.page_narrowing SET due_at = now() WHERE state IN ('moving', 'settling')"
   ```

3. Count what is left, until there is no `moving` or `settling`:

   ```sh
   dc exec postgres psql -U postgres -d unset -c \
     "SELECT state, count(*) FROM app.page_narrowing WHERE state <> 'finished' GROUP BY state"
   ```

A `moving` that stays means the member's PDS does not answer or their sign-in has ended. A `conflict` waits for the
member's own choice. Neither can be finished for them: do not delete the rows, and roll back only once the owner accepts
that those cards show again, or fix forward.

Before restoring an API image from before migration `20261222234934_access_ended`, `app.access_ended` must be empty. That
image does not read the table, so each row left is someone who would be let in again. With `web` stopped and `api`
running, ask for the visits of everyone a row waits for, and count what is left:

```sh
dc exec postgres psql -U postgres -d unset -c \
  "INSERT INTO app.graph_due (did)
   SELECT DISTINCT CASE WHEN state = 'pending' OR action LIKE 'admit%' THEN actor ELSE other END
     FROM app.access_ended WHERE state <> 'conflict'
   ON CONFLICT (did) DO UPDATE SET due_at = now()"
dc exec postgres psql -U postgres -d unset -c "SELECT action LIKE 'admit%' AS admits, state, count(*) FROM app.access_ended GROUP BY 1, 2"
```

| State      | What it waits for                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `pending`  | The data server of the member who asked, or for them to sign in again                                                             |
| `settling` | The same of the other person: their own list or record still says otherwise                                                       |
| `conflict` | The member who asked. No visit ends it: another app made the relationship anew, and they have to end it again or make it in unset |

A row that `admits` is a list to look at again, whatever its state, because a write to it may still land. Its visits come
45 seconds, ten minutes and a day after that write, and the last one ends it. So a rollback may have to wait a day.

Do not delete rows, and do not roll back while any is left: fix forward instead.

Restore previous app digests only after checking schema compatibility, and together with the commit they were built
from: the `migrate` command names a file inside the API image, so an image from before `packages/db` owned that command
needs its own commit's Compose files, with today's Tap definitions carried over as above. An image rollback does not undo a
migration: there are no down migrations, and a file marked `-- phase: contract` has already changed what the
previous release relies on (`grep -l 'phase: contract' packages/db/migrations/*/migration.sql`
lists them). After a contract migration, the older image may fail or misread data until a new migration or a
database restore puts the schema back. Migration 0007 converts auth IDs to UUID and explicitly assumes no earlier
deployed data; an older image is not automatically compatible. A database restore needs an operator decision because it can
discard newer writes. Keep volumes and keys intact; `down -v` is not a rollback procedure.

The long-running services and media-account one-shot have a memory ceiling, a process limit and logs in the host's
journal (`x-logging` in `compose.yaml`). The ceilings are starting points that were not measured: read `docker stats` under
real traffic, and raise one if a container is restarted for running out of memory.
Every service also has a `cpus` cap, sized for an assumed 4 vCPUs on VM646 (not stated elsewhere; adjust if the VM differs), so no one service can starve PostgreSQL; PostgreSQL has the largest share.
These limits and the `journald` log driver are verified for Docker only. Podman needs separate verification: it has its own journald log driver, and rootless cgroup v1 does not apply memory limits.

### Check the PDS from outside

After a deploy that changes Traefik, `traefik/pds.yaml` or the PDS, from outside the VM and before testers use it.
`deploy/test/edge` covers the routes, but Pangolin is not in it. Stop at the first that fails and put back Traefik's
flags and `traefik/pds.yaml` together, since each names the other's listeners.

1. **The limit counts each visitor.** From one network, send 40 wrong sign-ins:
   `for i in $(seq 40); do curl -s -o /dev/null -w '%{http_code} ' --json '{"identifier":"nobody.staging.unset.name","password":"wrong"}' https://staging.unset.ac/xrpc/com.atproto.server.createSession; done`.
   It answers 401, then 429. Within a minute, send one from another network, such as a phone's: 401. A 429 there means
   every visitor shares one address: Pangolin does not set `X-Forwarded-For` for this name.
2. **OAuth to the end.** In a private window, sign in at `https://staging.unset.sh` with a tester's handle: the PDS's
   page takes the password, and the browser returns signed in. Reload the page: still signed in.
3. **A repo and a blob.** `curl -sD - -o /dev/null 'https://staging.unset.ac/xrpc/com.atproto.sync.getRepo?did=<did>'`
   answers 200 with `application/vnd.ipld.car`; `com.atproto.sync.getBlob?did=<did>&cid=<cid>` answers 200 with the
   picture's type.
4. **The firehose.** `bun -e 'const s = new WebSocket("wss://staging.unset.ac/xrpc/com.atproto.sync.subscribeRepos"); s.onopen = () => console.log("open"); s.onmessage = () => console.log("event"); s.onclose = (e) => console.log("closed", e.code)'`
   prints `open`, then `event` when a tester saves a card, and stays open for two minutes.
5. **A handle's identity.** `curl https://<name>.staging.unset.name/.well-known/atproto-did` answers the member's DID, and
   the DID's document names that handle. Any other path at that name answers 404.

### Log retention

The privacy notice says server logs are kept about 30 days, so every container logs to the host's journal
(`driver: journald`) and journald drops what is older. Do this on the VM once, as root,
before deploying a compose file with the journald driver; without it, journald keeps logs until its default disk cap:

```sh
install -d /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/unset.conf <<'CONF'
[Journal]
Storage=persistent
MaxRetentionSec=30day
MaxFileSec=1day
SystemMaxUse=4G
CONF
systemctl restart systemd-journald
```

`MaxFileSec=1day` rotates the journal daily, so `MaxRetentionSec` can drop a whole day at a time. `SystemMaxUse`
caps the disk the journal may take; set it from the VM's free space. `docker logs <container>` still works with this
driver, and `journalctl CONTAINER_NAME=<container>` reads the same lines.

The notice also says these logs name no member. Our own loggers see to that; for the others it is a setting, which
`scripts/staging-log-privacy.test.ts` checks. It keeps out what they write for every request; a line from `warn` up can
still name a member:

- **Postgres** logs a slow statement without its values and a refused row without its key. To find an error, read its code
  (`23505`), the constraint in its message and the statement below it. A message that quotes a word it could not read still
  shows that word.
- **Ozone**, **the group host** and **Tap** log from `warn` up, so a request that was refused leaves no line there. Tap
  still names the repo it failed to read.
- **The PDS** logs nothing unless `LOG_ENABLED` is set, and **Traefik** has no access log.

Verify chat sign-in, two-member encrypted messaging, attachments, session restoration, and forbidden Matrix
routes; verify public PDS discovery, an invited tester OAuth flow, explicit space scopes and record writes.
Test a failed media-account setup prevents Synapse from starting, then recovery after correcting its inputs.
An image rollback cannot reverse PDS or Synapse schema changes; retain VM315 unchanged until acceptance.

## Health, metrics and alerts

Every long-running app container has a Docker health check: the image's `HEALTHCHECK` asks
`127.0.0.1:${PROBE_PORT:-8081}/health` inside the container. The API answers 503 when a Postgres pool does not
answer, or when the queue Valkey is older than 9.2 and cannot count the limits. The indexer
answers 503 when its loop has not turned for 3 minutes; it also needs Postgres and stops beating while Tap's channel is closed. Tap's own check asks its `/health` with the admin password. `docker inspect --format '{{.State.Health.Status}}' <container>` shows the state.
Compose does not restart an unhealthy container; it only marks it. `/health/live`, beside `/health`, answers 200 for as
long as the process runs, whatever it waits for: the cluster restarts a process by that one alone.

Each process has longer to stop than its slowest work takes, and Compose and the cluster wait for it
(each app's test of `deployedGraceMs`).

The API and image worker also put `certDaysLeft` in that answer: whole days until their
internal TLS certificate expires. They and web log `tls.cert_expiring` (warn, `count` = days left) at start and once a
day while 21 days or fewer remain. Web has no loopback probe, and its public `/health` stays `ok`, so only the log line
covers web's certificate. A renewed certificate is read at the next restart.

The API also puts `queueAway` there: 1 while the queue Valkey does not answer within half a second, or refuses the API's
password. The check stays healthy, because pages are served without the queue. Meanwhile picture
uploads are refused, and so are new members' follows and friend requests, whose daily limits are counted there;
background jobs wait. The log has `jobs.queue_away` (warn) once the connection closes, which a silent queue causes after
15 seconds, and `jobs.queue_back` when it returns.

It puts `jobsExhausted` there too: background jobs that used up their attempts in the last 24 hours, at most 100 of
each kind. It stays out while the queue Valkey does not answer, and never turns the check unhealthy. Each
such job is logged once as `jobs.exhausted` (error) with its name. A number above 0 needs someone: read that job's earlier
`jobs.failed` lines, and look for a later success, which does not lower the number. One with `reason` `stopping` is a
run a stopped process gave up; the queue has it done again.

`pagesStuck` is there too: pages still queued after eight tries. Their members' changes are not finished: a card may
still be where it was, or an audience may lack a new one. Nothing is given up, so the number falls by itself once the
cause is gone, most often a PDS that does not answer. Each further try logs `page.stuck` (error) with a `reason` and
nobody's name. A page is left out once a try found that it only waits for its member to sign in, and so is one whose
member is being deleted. The page of a member who is signed in nowhere is left out too once it was closed because
nobody could read it for a day; its tries go on and still log `page.stuck`. While such a page is tried again, every six hours at most, it can show here for seconds.

**The numbers to act on are `pagesOldestS` and `graphOldestS`:** for how many seconds the page, and the member whose
follows and friendships are due, that waited longest have been waiting. Both are 0 when nothing waits, and grow when each
try fails and also when nobody tries, because the looks at the table fail or the queue is stuck. Act when either passes
3600, an hour. `page.look_failed` and `graph.look_failed` in the log say that the looks fail. Otherwise the member's PDS,
or that of someone they wrote to, does not answer: one that is gone for good keeps the number up until its account is
deleted or moves, or its member is signed in nowhere and the page was closed. To find the pages, on the VM:

```sh
dc exec postgres psql -U postgres -d unset -c \
  "SELECT did, attempts, due_at, owed_since, unread_since FROM appview.page_change ORDER BY owed_since LIMIT 20"
dc exec postgres psql -U postgres -d unset -c \
  "SELECT did, attempts, due_at, owed_since FROM app.graph_due WHERE due_at <= now() OR attempts > 0 ORDER BY owed_since LIMIT 20"
```

The indexer's own answer says how far the index of public records is behind. `indexWaiting` counts the events Tap holds:
those the index has not taken, and commits kept back of repos Tap is reading. It rises while someone's repo is read and
falls again. **`indexBehindS` is the number to act on:** for how many seconds more than a hundred have waited without
becoming fewer by a tenth, or Tap has not said how many wait. The reader counts once a minute by itself, and a new reader
starts at 0. Above 900, 15 minutes, public pages are old: look at the indexer's log (the API's where that reads) and at
Tap's (`dc logs tap`). `indexFailing` counts events that
could not be stored, which Tap sends again, and `indexSilentS` the seconds since Tap last answered. `indexReader` is 1 in
the process that reads. `indexWaiting` stays out while another process reads and when Tap does not say within half a
second. None turns the check unhealthy.

`evidenceUnreportedS` is how many seconds the oldest match on the known-abuse list has waited for Ozone to take its report. A job
sends it again, at most 6 hours apart. Above an hour, look at Ozone first (`dc logs ozone`), then at `evidence.unreported` in
the API's log: `unavailable` is an Ozone that did not answer or failed, `refused` one that will not take it, and
`unreadable` a missing `SEAL_KEYRING` key. The package's id is in the database, and Alex can open the package itself:

```sh
dc exec postgres psql -U postgres -d unset -c \
  "SELECT id, created_at, report_tries, report_next_at FROM evidence.package WHERE unreported IS NOT NULL ORDER BY created_at"
```

`grantsOverdue` counts what is left to revoke of the community grants of members who left or were deleted, past its 24 hours. A job drops each in
time, every minute, so a number above 0 means that the job does not run: look at `queueAway` and `jobs.failed` with
`job: community-grant-ends`. The rows go by themselves in its next run.

`leftoversOverdue` counts deleted members for whom the late cleaning of what their plugins stored has not succeeded within
7 days. It runs hourly and is due a day after the deletion, so a number above 0 means that it has failed or not run for days:
look at `queueAway`, and at `jobs.failed` with `job: plugin-leftovers`, most often the plugin store not answering. The
number falls by itself in the next run that succeeds. Right after the release that brings this in, it can count everyone
deleted earlier until the first run.

Synapse serves Prometheus metrics on `synapse:9000/_synapse/metrics`. The port is not published or routed by Traefik, so
only containers on the same internal network reach it. Nothing scrapes it yet.

Alex sets the alert in Coolify's UI (documented events:
[Coolify notification events](https://coolify.io/docs/core/notifications/events)):

1. In Coolify, open **Notifications** and pick the channel to be told on (email, Discord, Telegram, Slack, Pushover or
   webhook); fill in and test its settings.
2. Under **Notification events**, in the **Resources** group, turn on **Resource status changes** and
   **Restart limit reached**. In the **Servers** group, turn on **Server unreachable** and **Server reachable**.
3. Save. Each channel keeps its own events, so repeat for a second channel.

Coolify notifies when a container stops or exits unexpectedly, or when it restarts one, after a two-minute recheck and
at most once per resource in 15 minutes. It has no event for a container that is running but unhealthy.
[`src/attention.ts`](../../../apps/api/src/attention.ts) covers that for the API and the indexer: it reads the health
answer inside its container and fails when a number above needs somebody. It looks four times, a minute apart, and tells
only what every look showed. Coolify runs it as a scheduled task and sends the message:

1. In the application, open **Scheduled Tasks** and add two tasks, one with container `api` and one with `indexer`:
   command `bun --no-env-file src/attention.ts`, schedule `*/10 * * * *`, timeout 300 seconds,
   **Run in a shell** off, since the image has none.
2. Press **Execute Now** on each. It should say `nothing to do`.
3. In **Notifications**, turn on **Scheduled task failure** for the channel. Leave **Scheduled task success** off.

Coolify tells the first failure, then at most one a day while it goes on, so a second sign in the same stretch comes with
the next day's message; the task's page lists each run. After more than a day of failures it switches the task off and
says so: turn it on again once the cause is gone.

Not covered: web's certificate and the image worker's, which
only their logs tell of; and the nightly backup, which runs on the VM outside Coolify. For the backup, look at
`systemctl status unset-backup` until it has a way to reach a person.

These instructions and configuration require live verification on the target VM. Certificate issuance,
DNS changes, credentials, registry publication and an end-to-end OAuth login were not performed while
preparing the environment.

## Rotate keys and certificates

Every key and certificate below lives in the staging secrets directory (the file names are in "Prepare secret files
and certificates") unless the entry says otherwise. Rotation is the same three steps each time: add the next one
beside the current one, switch to it (and rewrap or wait), then retire the old one only once nothing still needs it.
Never print a key while doing this; name files by path. Every secret is rotated again at the first production deploy.

Two rules hold for every step below. A replacement file keeps the old file's owner and mode
(`chown --reference=<old> <new> && chmod --reference=<old> <new>` before moving it into place), since file-backed
secrets keep host permissions and each service reads as its own UID. And "recreate" means a Coolify redeploy of that
service (or `docker compose up -d --force-recreate <service>`): a plain restart keeps the old environment values and the
file the container was created with.

### Seal keyrings

`seal-keyring.json` (API) and `door-seal-keyring.json` (chat door) each hold one to four keys and name the `active`
one ([keyring parser](../../../packages/seal/src/keyring.ts)). The two keyrings never share a key.

1. Add: write 32 random bytes to a private file, `(umask 077; openssl rand -base64 32 > next-seal-key)`, and put
   them under a new kid (never `jwe`, which is reserved) beside the existing keys without printing them. `active` stays:
   `(umask 077; jq --arg kid <new-kid> --rawfile key next-seal-key '.keys[$kid] = ($key | rtrimstr("\n"))' seal-keyring.json > seal-keyring.next.json)`,
   then move the new file over the old one and delete `next-seal-key`. Recreate every copy of what reads the keyring:
   the API for `seal-keyring.json`, the chat door for `door-seal-keyring.json`.
   **Every copy must know the new key before any seals with it.** A copy that does not cannot open what another sealed,
   so what needs a member's data server fails there. Go on only when no copy from before this step runs.
2. Switch: `(umask 077; jq --arg kid <new-kid> '.active = $kid' seal-keyring.json > seal-keyring.next.json)`, move it over
   the old one and recreate them again. New values are sealed with the new key, and every listed one still opens, so
   old and new copies may run side by side here. Rewrap only once all of them have switched, or one that has not keeps
   sealing under the old kid.
3. Rewrap: `docker exec <api> bun src/libs/postgres/rewrap-cli.ts` and `docker exec <chat-door> bun src/rewrap.ts`
   (the `seal:rewrap` scripts' entry points; package scripts fail with `MissingShell` in the distroless images). Each run
   moves every sealed value to the active key, logs
   `seal.rewrap_moved`, `seal.rewrap_failed` and `seal.rewrap_left` per column and kid, and exits 0 only when nothing
   is left under another key. The API's run opens each value and seals it again, and its log names a key by the start of
   the key's hash; the door's re-wraps the data key alone and names the kid. A run can be interrupted and run again.
4. Retire: remove the old kid only after a run reports zero left. Removing it earlier makes those values unreadable.

What the door's run does not prove: it does not check the data's AEAD tag, so a value is shown readable only when the
service later unseals it. Form columns (the API's evidence packages) are skipped: those are sealed to Alex's offline
box key (`sealTo`), not to the keyring, so no keyring rotation touches them and a run cannot report on them. A run also skips `sealed` of the API's OAuth tables, which it no
longer reads.

**A key of the API's that is really lost** cannot be made again; put it back from the restricted backup if there is one.
Otherwise add a new key as the `active` one. Nobody is locked out:

- Members stay signed in, but what needs their data server is unavailable. The page does not ask them to reconnect, as
  the API cannot tell a lost key from one that is still to come. Each member signs out and in once, and that works.
- The grant they had is set aside as it is (`oauth.grant_set_aside`, `key_missing`). The API cannot end it at their
  server. It is selected for at most seven days, in case the key turns up, and removed at the next hourly pass. A member
  can withdraw it at their server.
- A community's grant stays closed and is kept, so what needs it is unavailable until the key is back.
- Sign-ins under way start again.

Keep the kid of a lost key for that key: another key under the same name reads as damaged values, not as a missing key.

### Chat envelope signing keys

Each role signs with one Ed25519 key, and each reader holds that role's one public key
([chat-envelope](../../../packages/chat-envelope/src/index.ts)). Envelopes and tickets live 60 seconds. Readers
don't yet accept two keys per role, so a change refuses that role's envelopes between the recreates.

| Role (private key file)            | Signer    | Readers and where they read the public key                                  |
| ---------------------------------- | --------- | --------------------------------------------------------------------------- |
| `api` (`chat-ticket-signing-key`)  | API       | Chat door `CHAT_TICKET_PUBLIC_KEY`; Synapse config `chat_ticket_public_key` |
| `erase` (`chat-erase-signing-key`) | API       | Synapse config `chat_erase_public_key`                                      |
| `door` (`chat-door-signing-key`)   | Chat door | API `CHAT_DOOR_PUBLIC_KEY`; Synapse config `chat_door_public_key`           |

1. Write the next private key straight to a private file,
   `(umask 077; openssl genpkey -algorithm ed25519 -out next-signing-key)`, and its raw public key as unpadded
   base64url to another,
   `openssl pkey -in next-signing-key -pubout -outform DER | tail -c 32 | basenc --base64url | tr -d '=\n' > next-public-key`.
2. Replace the signer's private key file, set each reader to the new public key (the Coolify variable, or the
   Synapse config file's content), and recreate the signer and the readers together.

The API holds both the `api` and the `erase` keys, and account and media deletion run in the API. That is accepted
for staging; moving the erase key out of the API is a separate piece of work.

### Agent token signing key (JWKS)

Better Auth's jwt plugin keeps its signing keys in `auth.jwks`, encrypted under the Better Auth secret. A key signs
for 90 days; the next token after that mints a new one, and the old key stays in the served JWKS for 30 more days
(`JWKS_ROTATION_S`, `JWKS_GRACE_S` in [better-auth.ts](../../../apps/api/src/libs/auth/better-auth.ts)). Nothing
needs doing by hand, with one exception: keys made before rotation was configured have no `expiresAt` and never
rotate. Start their rotation once with `UPDATE auth.jwks SET "expiresAt" = now() WHERE "expiresAt" IS NULL;` as the
migrator. Two API replicas can each mint a key at the same moment; both are published, so tokens from either verify.
A token held past the grace period stops working and the agent authorizes again.

### Tap admin password

`tap-admin-password` is one value with no overlap: replace the file, then recreate `tap` and `indexer` together. The
indexer reopens Tap's channel by itself, and Tap keeps what it has not acknowledged, so records arrive late, not never.

### Better Auth secret

Better Auth's secret (API only) can be versioned: `BETTER_AUTH_SECRETS_FILE` holds `<version>:<secret>` entries,
comma-separated, the current first (1 to 4, each at least 32 bytes; `docs/env/api.md`). The current version signs
session tokens and encrypts authenticator secrets, backup codes and the agent signing keys; every listed version
still decrypts, and `better-auth-secret` opens what was encrypted before versioning. To move to it without signing
anyone out, Alex places `better-auth-secrets` as `1:` followed by the value of `better-auth-secret`, mounts it beside
the old file and sets `BETTER_AUTH_SECRETS_FILE`. To rotate, he puts a new version first and keeps the old ones;
every member is then signed out, since Better Auth 1.7.30 checks session signatures against the current version only.
Drop a version only once nothing encrypted under it remains.

### atproto OAuth keyset

The OAuth file is a private JWKS object with a `keys` array. Keep it mounted only in API. With the pinned SDK,
new authorization flows select the first active ES256 key in array order. Optional `nbf` and `exp` use Unix
seconds; a key must be active and unrevoked. Existing OAuth state/sessions remember their selected `kid`, so
retain the old private key and its advertised public key while those sessions need it. To rotate, Alex places
a new unique-`kid` key before retained keys and restarts API. Publish the new public key before relying on it
for assertions; a future `nbf` can stage this transition. Verify discovery and a new sign-in before retiring
anything. There is no assumed fixed safe overlap period, and deleting or expiring an old key can invalidate
existing upstream sessions. Startup refuses malformed keys, duplicate IDs and a keyset with no active signer.

### Certificates

| Certificate           | Presented by                                     | Trusted through                  |
| --------------------- | ------------------------------------------------ | -------------------------------- |
| `api.crt`             | API, as server and as client to the image worker | `server-ca.crt`                  |
| `web.crt`, `door.crt` | Web, chat door as API clients                    | `client-ca.crt`                  |
| `image-worker.crt`    | Image worker                                     | `image-worker-ca.crt` (API only) |

The API and image worker show `certDaysLeft` in their loopback `/health` answer, and they
and web log `tls.cert_expiring` daily from 21 days before expiry (see "Health, metrics and alerts"). A process reads
its certificate at start only, so a renewed certificate takes effect when the service is recreated.

1. Add: issue the next leaf from the same CA with the same SAN and key usage as the table in "Prepare secret files
   and certificates".
2. Switch: replace the `.crt` and `.key` files together and recreate that service. Check `certDaysLeft` went up.
3. Retire: nothing to remove for a leaf under the same CA.

A new CA is a longer change: first add the new CA to every trust file beside the old one, recreate every service that
trusts it, then move leaves to the new CA one by one, and remove the old CA last. Bun 1.5.0's `fetch`
accepts leaves of either CA when one file holds both; check a handshake from each client before retiring the old CA.

## Group host

Communities run on Atmosphere Groups' group host (`group-host` and `group-host-console`, one image pinned by digest),
at `https://groups.staging.unset.ac` with community handles under `.c.staging.unset.name` (production: `.c.unset.name`).
PDS-type services live on `.ac`. `groups.staging.unset.ac` needs nothing new: `*.staging.unset.ac` resolves to the
Pangolin edge, Pangolin passes it through to Traefik's `pdssecure`, and the PDS certificate's `*.staging.unset.ac`
covers it. Community handles need:

- An A record `*.c.staging.unset.name` pointing at the Pangolin edge, and the deSEC token able to write TXT
  `_acme-challenge.c.staging` on unset.name, so Traefik can issue `*.c.staging.unset.name`
  ([traefik/groups.yaml](traefik/groups.yaml)).
- Pangolin's hand-written SNI passthrough (`dynamic_config.yml`, router `unset-staging-pds-handles`) also matching
  `*.c.staging.unset.name`, sent to Traefik `:8444`. Pangolin's UI cannot express SNI passthrough.
- `FOUNDER_ISSUERS` (in compose.yaml): unset's DID, `did:web:staging.unset.sh`, which signs founders' admissions with
  the API's `SERVICE_SIGNING_KEY_FILE`. Only a member founding through unset gets an admission the host accepts.
- `HOST_ADMINS` (in compose.yaml): unset's DID, so after each founding unset ends the founder status the admission gave
  (`removeFounder`); a member founds only through unset. Without it the host refuses that call and the API logs
  `community.founder_kept`. A job asks again every five minutes (`community-founder-ends`) and logs
  `community.founder_ended` with how many it ended.

The first two were in place on 2026-12-08.

The `group-host-data` volume holds every group's database, blobs and signing keys (`host-secrets.json`); the nightly
backup ([backup/README.md](backup/README.md)) includes it. Never run two hosts over it.
