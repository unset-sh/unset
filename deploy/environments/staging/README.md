# Run staging on the homelab VM

This environment runs one web process and one API on an Ubuntu 24.04 LTS x86-64 VM, using Docker Engine
and Compose 2.24.4 or newer. Pangolin's separately managed connector runs on the same VM. The public
origin is `https://staging.unset.sh`. All app settings use `UNSET_ENV=prod`, which enables deployed TLS
requirements; `SEARCH_LISTING=off` keeps staging out of search indexes.

```text
Browser → HTTPS Pangolin → tunnel + HTTPS Traefik :8443 → private HTTP web :3000
                                                        web → mTLS API :8080
                                                        API → Postgres / HTTPS OpenFGA
```

Only Traefik joins the connector network. Web, API, Postgres and OpenFGA publish no host ports. The API has
an egress network for identity/PDS requests; Postgres and OpenFGA stay on the private data network. Web uses
its documented in-memory rate limiter with `TRUSTED_PROXY_MODE=socket`: member and site limits remain.
Forwarded address headers are ignored, so there is no per-client IP limit in web. Sign-in (`POST /login` and
`GET /auth/callback`) is limited per browser by the `__Host-login_attempt` cookie, which web mints when the sign-in
form is opened and checks itself; a sign-in step without it is refused before any limit is spent. The shared sign-in
ceiling stays as a backstop. The cookie is not an identity, so a per-address limit at the edge is still wanted: see
[the Traefik guide](traefik/README.md#limit-requests-per-client-address) for what is and is not verifiable. Before using header mode, verify the
actual forwarding chain and configure exclusive proxy addresses. Add shared TLS Valkey before scaling web.
RustFS is not a current API startup
dependency and is not included in this first environment.

## Before first boot

The files prepare a deployment; they do not provision the VM, DNS, Pangolin or credentials. Alex supplies
staging secrets and certificates by hand, as required by this repository's rules.

- Review the environment configuration before merging it. Use the exact app commit that passed Linux CI,
  including HTTPS OAuth support and the session-boundary changes. The two staging image workflows run
  after merge and produce `ghcr.io/unset-sh/staging/api` and `ghcr.io/unset-sh/staging/web` by digest.
- Complete the registry's first-push repository-link/access/visibility setup described by
  [the pinned image workflow guide](https://github.com/unset-sh/tooling/blob/b779ee50512ff9d93559a664b9d755116171d85c/docs/build-staging-images.md).
  A private package needs a read-only pull credential on the VM, supplied by Alex.
- Resolve the [Pangolin upstream certificate-verification prerequisite](traefik/README.md#connect-pangolin-with-certificate-verification).
  Pangolin 1.25.3's custom SNI option alone disables verification. Do not open traffic until the effective
  transport checks both the certificate chain and `staging.unset.sh` name.
- Point `staging.unset.sh` at the existing Pangolin public edge. Its browser-facing certificate is managed
  by Pangolin. Traefik obtains a separate Let's Encrypt certificate using deSEC DNS-01 for the upstream hop.

Copy `staging.env.example` to `staging.env` and fill in its non-secret values. The file is ignored by Git.
`API_IMAGE_DIGEST` and `WEB_IMAGE_DIGEST` contain only the 64 hex characters after `sha256:`; record the
correct service for each output. `UNSET_COMMIT` is the full source SHA shared by both images. The OpenFGA
IDs may remain empty while initializing infrastructure; API startup refuses them until populated.

Verify each image before pulling it into the running environment. Replace the placeholders with the
chosen image reference, source SHA and the caller's pinned tooling revision; API and web each need a check:

```sh
gh attestation verify oci://ghcr.io/unset-sh/staging/APP@sha256:IMAGE_DIGEST \
  --repo unset-sh/unset \
  --signer-workflow unset-sh/tooling/.github/workflows/image-staging.yml \
  --signer-digest b779ee50512ff9d93559a664b9d755116171d85c \
  --source-ref refs/heads/staging \
  --source-digest SOURCE_COMMIT \
  --deny-self-hosted-runners
```

Use Docker's supported Engine/Compose packages for Ubuntu. From the repository root, define a convenience
function for the following commands. It passes configuration filenames only, never secret contents:

```sh
dc() {
  docker compose --env-file deploy/environments/staging/staging.env \
    -f deploy/environments/staging/compose.yaml "$@"
}
docker network create unset-staging-connector
dc config --quiet
```

Create the connector network only if absent. Attach the owner-managed Newt or supported Pangolin site
connector to that network persistently in its own configuration; never attach it to `app`, `data` or `edge`.
The connector and Traefik need outbound connectivity. No router port-forward to the VM is needed for
Traefik's DNS-01 challenge.

## Prepare secret files and certificates

`STAGING_SECRETS_DIR` defaults in the example to `/etc/unset/staging/secrets`. Keep that host directory
restricted to the operator; mount only the files a service needs. Compose file-backed secrets retain host
file permissions, so provision files readable by each container's UID. API, web, migration and OpenFGA run
as 65532; Traefik runs as 65534. Check the pinned infrastructure images' runtime UIDs when provisioning
their files.
Do not put secrets in `staging.env`, shell arguments, Compose values or captured logs.

| File in the secret directory                                          | Consumer and content                                                                                    |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `postgres-password`                                                   | Postgres superuser password                                                                             |
| `openfga-db-password`                                                 | OpenFGA database-role password; matches its datastore URI                                               |
| `pg-migrator-password`                                                | Product database owner's password, at least 16 bytes                                                    |
| `pg-backend-password`, `pg-backend-auth-password`, `pg-door-password` | Separate runtime-role passwords (`pg-door-password`: the chat door); printable ASCII, at least 16 bytes |
| `pg-indexer-password`                                                 | Indexer runtime-role password; printable ASCII, at least 16 bytes; required by product migration        |
| `openfga-config.yaml`                                                 | OpenFGA datastore URI and preshared-key configuration, described below                                  |
| `openfga-key`                                                         | The same preshared key for API and first-boot administration, at least 16 bytes                         |
| `better-auth-secret`                                                  | Application-session signing secret, at least 32 bytes                                                   |
| `seal-keyring.json`                                                   | Sealing keyring accepted by the [seal keyring parser](../../../../packages/seal/src/keyring.ts)         |
| `atproto-oauth-keyset.json`                                           | API-only private JWKS for confidential OAuth; unique `kid`, active ES256/P-256 key                      |
| `api.crt`, `api.key`                                                  | API server certificate/key, DNS SAN `api`, server-auth usage                                            |
| `server-ca.crt`                                                       | CA trusted by web for the API server certificate                                                        |
| `web.crt`, `web.key`                                                  | Web's separate client certificate/key, client-auth usage                                                |
| `client-ca.crt`                                                       | CA trusted by API for web's client certificate                                                          |
| `openfga.crt`, `openfga.key`                                          | OpenFGA HTTPS server certificate/key, DNS SAN `openfga`                                                 |
| `openfga-ca.crt`                                                      | Dedicated internal CA trusted by API and OpenFGA bootstrap commands                                     |
| `desec-token`                                                         | Restricted DNS-01 credential, read by Traefik through `DESEC_TOKEN_FILE`                                |

Provision the internal certificates with your existing PKI procedure and renew them before expiry.
Traefik's Let's Encrypt certificate does not replace these mTLS and internal-service certificates.
`NODE_EXTRA_CA_CERTS` adds the OpenFGA CA to API's process-wide default trust; keep that CA dedicated and
verify both its expected certificate and rejection of an unrelated one. The explicit web/API mTLS CA
configuration retains its separate trust roots.

The OAuth file is a private JWKS object with a `keys` array. Keep it mounted only in API. With the pinned SDK,
new authorization flows select the first active ES256 key in array order. Optional `nbf` and `exp` use Unix
seconds; a key must be active and unrevoked. Existing OAuth state/sessions remember their selected `kid`, so
retain the old private key and its advertised public key while those sessions need it. To rotate, Alex places
a new unique-`kid` key before retained keys and restarts API. Publish the new public key before relying on it
for assertions; a future `nbf` can stage this transition. Verify discovery and a new sign-in before retiring
anything. There is no assumed fixed safe overlap period, and deleting or expiring an old key can invalidate
existing upstream sessions. Startup refuses malformed keys, duplicate IDs and a keyset with no active signer.

Create `openfga-config.yaml` privately, following this structure. Replace the placeholders locally; the
URI password is URL-encoded and matches `openfga-db-password`, while `keys` contains `openfga-key`:

```yaml
datastore:
  engine: postgres
  uri: postgresql://openfga:URL_ENCODED_PASSWORD@postgres:5432/openfga?sslmode=disable
authn:
  method: preshared
  preshared:
    keys: [PRESHARED_KEY]
```

OpenFGA migration and runtime both read this mounted secret. TLS flags are set by Compose. Postgres uses
plain TCP only within the isolated Compose data network, as allowed by the API's service-name contract.

Follow [Configure staging TLS](traefik/README.md) for the deSEC token, ACME contact, persistent state
permissions, initial test issuance and trusted Let's Encrypt issuance. Keep ACME account/certificate state
and the application sealing keyring in restricted backups; do not recreate them during routine updates.

## Initialize and start

The Postgres init scripts run only on an empty data volume. They create separate `openfga` and `unset`
databases; `migrator` owns the latter. Each script reads its role password from the secret file and sends
PostgreSQL a SCRAM-SHA-256 verifier in the form `scramVerifier()` builds
(`apps/api/src/adapters/postgres/roles.ts`), so the cleartext is not in the statement. Reusing an old
volume does not run newly added init scripts.
Inspect an existing deployment and use an explicit reviewed migration procedure; never erase its volume
to make first-boot instructions apply.

From the repository root, with `dc` defined above and the approved image references in `staging.env`:

```sh
dc pull
dc up -d postgres openfga
dc run --rm --no-deps openfga-store
```

Wait for OpenFGA to finish its database migration and start before the last command. A successful store
creation prints a non-secret ULID. Save it as `OPENFGA_STORE_ID` in `staging.env` immediately. This command
creates a store on every successful invocation; do not rerun it for upgrades or after receiving an ID.
If the response is lost, inspect existing stores before retrying. Then write the model from the same API
image the application will run:

```sh
dc run --rm --no-deps openfga-model
```

Save the printed model ID as `OPENFGA_MODEL_ID`. A model is immutable; retain previous model IDs for
compatible rollback. Now run the product migration and start the app:

```sh
dc run --rm migrate
dc up -d api web traefik
dc ps
```

Migration must exit zero before continuing. `up` also enforces the migration dependency: a new/recreated
migration service may run again, which the migration CLI supports. Its credentials remain separate from
both runtime roles, whose passwords it synchronizes after successful migrations. API must become healthy
before web starts, then web before Traefik. Investigate a failed dependency before opening traffic.

Create the Pangolin HTTPS resource only with the verified upstream transport described in the TLS guide.
Its target is `traefik:8443`, with Host and certificate name `staging.unset.sh`. Allow anonymous access to
the exact `/oauth-client-metadata.json` path so authorization servers can fetch HTTP 200 JSON without a
redirect. It contains public keys only. Other paths may retain Pangolin authentication. The callback is
the browser route `/auth/callback`; test expiry/re-authentication preserving the callback query and nonce
before relying on that gate. Do not require public client certificates on the metadata hostname.

## Deploy through Coolify

The "Deploy to Staging" workflow (`.github/workflows/deploy-staging.yml`) first pins the Coolify
application's `git_commit_sha` to the selected image source commit. It then writes `UNSET_COMMIT`,
`API_IMAGE_DIGEST` and `WEB_IMAGE_DIGEST`, starts the deploy and waits. If Coolify rejects the source
update, the workflow stops before updating variables or starting a deployment. The Compose file and
repository scripts therefore come from the same commit as the selected images, rather than a moving
branch HEAD. A later manual Coolify deploy retains that pinned commit until the workflow updates it.
Configure the remaining settings once. This setup targets Coolify 4.7.10; a successful live deployment
still needs the checks in [Verify and recover](#verify-and-recover).

Coolify's YAML loader rejects the `!override` tags in the canonical [compose.yaml](compose.yaml), even in
raw mode. Use the generated [compose.coolify.yaml](compose.coolify.yaml), which resolves `extends` and
Compose overrides before Coolify reads it. Edit the canonical configuration, then regenerate and check
its adapter from the repository root:

```sh
python3 deploy/environments/staging/generate-coolify.py
python3 deploy/environments/staging/generate-coolify.py --check
```

The generator requires Python 3 and Docker Compose. It leaves environment references unresolved and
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

Both `migrate` and `openfga-migrate` set `restart: "no"`. They must exit successfully before their dependent
services start; a successful exited migration container is expected. Provision `pg-indexer-password` before
deploying: the product migration synchronizes every role in its roster, including indexer, even though this
stack does not run an indexer service.

Complete these prerequisites:

- **Variables to set in Coolify (not written by the workflow):** `STAGING_SECRETS_DIR`, `ACME_EMAIL`,
  `ACME_CA_SERVER` (optional), `OPENFGA_STORE_ID` and `OPENFGA_MODEL_ID`. The workflow
  owns the other three. Compose refuses to start while a required one is empty.
- **On the Coolify server, by hand:** the secret files under `STAGING_SECRETS_DIR` (table above), the existing
  persistent ACME directory, the `unset-staging-connector` network with the Pangolin connector attached, and
  `docker login ghcr.io` with a read-only token for private staging images.
- **First boot only:** run [Initialize and start](#initialize-and-start) once, in that order, on the server.
  Put the store and model IDs in Coolify before the first workflow run. When adopting an existing deployment,
  reuse its IDs and ACME directory; do not create another OpenFGA store. Later workflow deploys update the source pin and the three
  digest/commit variables.
- **GitHub:** the `COOLIFY_TOKEN` secret (deploy and write permissions) in the `staging` environment.

## Verify and recover

Verify the trusted certificate through Pangolin and from the connector network, including explicit
rejection of a wrong-name or untrusted upstream certificate. Confirm the connector cannot reach API,
Postgres or OpenFGA. Check anonymous metadata, sign-in, settings, logout and session restoration after a
restart. Confirm requests to `/`, `/robots.txt`, `/sitemap.xml` and `/sharing/unset.png` retain staging's
noindex behaviour. Test API rejection without web's client certificate and rejection of forged forwarded
client addresses. Restart the VM to confirm restart policies, data and ACME state persist.

Before an update, record source SHA, both app digests, store/model IDs and a consistent database backup.
Take backups through the operator's existing protected procedure. Keep schema, model and app versions
compatible; the session-expiry API change must precede its web update. Run migrations before replacing API,
then update web and confirm the same checks. Monitor readiness failures, authentication errors, migration
errors and certificate renewal failures; stop rollout on any critical-flow failure.

Restore previous app digests only after checking schema compatibility. Migration 0007 converts auth IDs
to UUID and explicitly assumes no earlier deployed data; an older image is not automatically compatible.
There are no automatic down migrations. A database restore needs an operator decision because it can
discard newer writes. Keep volumes and keys intact; `down -v` is not a rollback procedure.

Postgres, OpenFGA, the API, web and Traefik have a memory ceiling, a process limit and size-rotated `local` logs
(`x-logging` in `compose.yaml`). The ceilings are starting points that were not measured: read `docker stats` under
real traffic, and raise one if a container is restarted for running out of memory.
These limits and the `local` log driver are verified for Docker only. Podman needs separate verification: the `local` log driver is not in its list of log drivers, `max-file` rotation needs conmon 2.2 or later, and rootless cgroup v1 does not apply memory limits.

These instructions and configuration require live verification on the target VM. Certificate issuance,
DNS changes, credentials, registry publication and an end-to-end OAuth login were not performed while
preparing the environment.
