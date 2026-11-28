# Langfuse homelab service

Langfuse **v4.83.0** was deployed on November 27, 2026 to a new isolated
homelab VM: web, worker, PostgreSQL, ClickHouse, Redis and MinIO, plus a storage
bootstrap job. All six services are healthy. Owner login, authenticated project
access, OTLP ingestion and a presigned media round trip passed; synthetic trace
and media records were then removed. See [deployment status](deployment.md) for
access, exact VM identity and remaining maintenance work.

The optional AI gateway is omitted. This independent stack does not use Unset's
database, RustFS, credentials, networks or volumes.

## Deployment prerequisites

The [fresh VM procedure](vm-plan.md) was executed for pve-02 VM 641 with
4 vCPUs, 16 GiB RAM and a 128 GiB disk. The following prerequisites also apply
to any separately authorized future installation; do not rerun creation on 641.

- Confirm the exact SSH target, Docker context and owner-approved destination.
  Inspect existing Compose projects, volumes and listening ports first. Choose
  an unused project name; never point this definition at an existing Langfuse
  installation or reuse its volumes without a separate migration plan.
- Use a Linux `amd64` or `arm64` host with Docker Engine and Compose **2.30.0+**
  (`env_file.format: raw`). Allow at least 4 CPU cores, 16 GiB RAM and 100 GiB
  available storage. The limits here suit initial homelab use, not an established
  production workload. Podman compatibility has not been tested.
- Credential provisioning requires Alex's authorization for the selected host.
  For this deployment, authorized new credentials were generated only inside
  VM 641 and retained under `/srv/langfuse-private`; no values are committed.
- No container ports are published on the VM. Private SSH tunnels bind to
  laptop `127.0.0.1` only: web `13000` and S3 `19090`, needed for browser media.
  Forward to the inspected web and MinIO container IPs, not VM loopback. Docker
  29.10.0 suppresses published ports on this internal-only network. The MinIO
  console is disabled; no Pangolin route is configured.
- Registry digest integrity, architecture and source metadata were checked, and
  the pinned images were pulled on the new VM. Image signature/attestation
  verification and vulnerability scans remain outstanding; do not confuse
  digest integrity with publisher-signature verification.

The private Docker network is `internal: true`. Ingestion and local storage work
without provider credentials. External SMTP, OAuth, webhooks and model calls
require a separately reviewed egress change. Telemetry, the in-app agent, code
evaluation and AI gateway are disabled. SDK instrumentation and sending Unset
traces are separate work; establish masking, retention and access controls first.

## Files and secrets

`settings.env.example` contains only non-secret settings. Copy it to an
operator-owned settings file outside the repository and set an absolute
`LANGFUSE_SECRETS_DIR`. Keep that directory outside the checkout and accessible
only to its owner and the Docker service. Do not show expanded Compose output or
`docker inspect` environment data when using real values.

Provision these files under that directory:

| File                                           | Required content                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------- |
| `postgres-root-password`                       | Dedicated PostgreSQL bootstrap administrator password, one line. |
| `database-password`                            | Dedicated `langfuse` database role password, one line.           |
| `minio-root-user`, `minio-root-password`       | Dedicated MinIO administrative identity, one line each.          |
| `minio-app-access-key`, `minio-app-secret-key` | A different dedicated application identity, one line each.       |
| `app.env`                                      | Application connection values listed below.                      |
| `web.env`                                      | Web session secret and initial owner settings listed below.      |
| `clickhouse.env`                               | `CLICKHOUSE_PASSWORD`, matching `app.env`.                       |
| `redis.env`                                    | `REDIS_AUTH`, matching `app.env`.                                |
| `redis.conf`                                   | Protected Redis server configuration with the same password.     |

The four environment files use native Compose **raw** format: `KEY=value`,
without surrounding quotes or interpolation. Literal `$` characters remain
literal. Do not add unrelated account or provider credentials. Keep environment
files owner-readable only. File-backed Compose secrets preserve host file
permissions; `uid`/`gid`/`mode` remapping is not generally implemented for them.
The seven mounted secret files must be readable by their container users, including
MinIO UID 65532. If readable file modes are needed, retain the enclosing host
directory at mode `0700`; do not make that directory public.

`app.env` must contain:

- `DATABASE_URL=postgresql://langfuse:<URL-encoded-password>@langfuse-postgres:5432/langfuse`
- `SHADOW_DATABASE_URL=postgresql://langfuse:<URL-encoded-password>@langfuse-postgres:5432/langfuse_shadow`
- `SALT` and `ENCRYPTION_KEY` (the latter exactly 64 hexadecimal characters).
- `CLICKHOUSE_PASSWORD` and `REDIS_AUTH` matching the dedicated services, each
  exactly 64 lowercase hexadecimal characters. The pinned ClickHouse migration
  script directly assembles a connection URL, so arbitrary reserved characters
  in its password can break startup.
- `LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID` and
  `LANGFUSE_S3_MEDIA_UPLOAD_ACCESS_KEY_ID`, both matching `minio-app-access-key`.
- `LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY` and
  `LANGFUSE_S3_MEDIA_UPLOAD_SECRET_ACCESS_KEY`, both matching `minio-app-secret-key`.

`web.env` must contain `NEXTAUTH_SECRET`. Public signup is disabled, so a fresh
stack also needs `LANGFUSE_INIT_ORG_ID`, `LANGFUSE_INIT_ORG_NAME`,
`LANGFUSE_INIT_USER_EMAIL`, `LANGFUSE_INIT_USER_NAME` and
`LANGFUSE_INIT_USER_PASSWORD` for the owner-provided first account. Optionally
provision `LANGFUSE_INIT_PROJECT_ID`, `LANGFUSE_INIT_PROJECT_NAME` and a matching
`LANGFUSE_INIT_PROJECT_PUBLIC_KEY` / `LANGFUSE_INIT_PROJECT_SECRET_KEY` pair;
otherwise create the first project after sign-in. These are Langfuse application
keys, not model-provider keys. Remove initial user-password variables after the
first verified login, retaining `NEXTAUTH_SECRET`. Remove all three
`LANGFUSE_INIT_USER_*` entries together.

PostgreSQL's first-volume initialization creates a non-superuser `langfuse` role
owning only its application and shadow databases. The app never receives the
PostgreSQL bootstrap password. The storage job creates a private `langfuse`
bucket and grants its separate application identity object access to that bucket
only. It does not reset an existing identity's password. Secret rotation needs
service-specific changes; changing a file alone does not rotate stored accounts.
MinIO passwords travel to `mc` over stdin, with upstream errors replaced by
generic messages; its application identity name can still appear in IAM command
arguments. Redis reads its password from a mounted configuration file instead
of command arguments. Docker administrators remain trusted: they can inspect
container environments and mounted secrets.

### Optional owner-run provisioning

[provision.py](provision.py) uses Python 3.9+ and the standard library. It is
for owner-authorized creation of a **new** stack only. It generated the new
VM's credentials after explicit authorization. Run it on the selected host with its local
Unix-socket Docker context. The destination must not exist; its parent must be
operator-owned and not writable by other users.

```sh
python3 provision.py preflight --directory /absolute/private/path/langfuse-new --project unset-langfuse-homelab
# Only after the owner authorizes credential generation for this target:
python3 provision.py create --directory /absolute/private/path/langfuse-new --project unset-langfuse-homelab
python3 provision.py check --directory /absolute/private/path/langfuse-new --project unset-langfuse-homelab
```

`preflight` checks engine resources, Compose version, existing project resources
without reading or generating secrets. SSH tunnel port availability is a separate
laptop check. `create`
repeats those checks, creates protected files exclusively and never overwrites
an existing destination. `check` reads only that prepared directory, checks
ownership, permissions, formats and matching credentials, and prints no values.
It is an explicit credential-access operation for the operator. The initial
owner defaults to `langfuse@mx.v2e.sh`; use `--owner-email` to choose another.
Web and media origins have explicit CLI options. The generated `settings.env` points
to the new directory's `secrets/` folder. No command starts containers.

Keep partial directories for owner inspection after a failure. The helper never
removes, reuses or rotates them. Its synthetic tests use a deterministic test
token supplier and never invoke the real credential generator or Docker.

## Review and start

On the selected host, from this service directory, select the operator-owned
settings file. This command validates quietly and does not start containers:

```sh
docker compose --env-file /absolute/path/langfuse-settings.env -f compose.yaml config --quiet
```

For a new installation, confirm that the selected project's named volumes are
new. After the target, secret provisioning and routing are reviewed, the
deployment command is:

```sh
docker compose --env-file /absolute/path/langfuse-settings.env -f compose.yaml up -d --wait --wait-timeout 300
```

This command pulls images, creates persistent state and runs database migrations;
it was executed on the authorized new VM. A failed start is not permission
to remove volumes or bypass authentication. Diagnose the individual failing
service without printing secrets or private trace contents.

Through the laptop SSH tunnel, verify
`http://127.0.0.1:13000/api/public/health?failIfDatabaseUnavailable=true`, worker
container health, successful storage-job completion, owner login and one
synthetic trace/media upload. Remove synthetic test data through the application
afterward. Neither configuration validation nor a green HTTP response proves
the ingestion and storage pipeline works.

On the VM, check web and worker health through their existing container checks;
use the fixed local Docker Unix socket and an empty Docker configuration directory.
The Docker host can reach the private container IPs directly. Resolve those IPs
after container recreation; an old SSH tunnel does not follow a new container IP.
For a future public route, separately review the connector topology and HTTPS
web/S3 origins. No public route or TLS certificate is created by these files.

## Persistence and upgrades

Five project-scoped named volumes hold PostgreSQL, ClickHouse data and logs,
Redis AOF, and MinIO objects. Arrange backups of database and object data plus
the owner-held secrets, and test restore into a different project before keeping
valuable traces. This single-host stack is not highly available. Never run
`down --volumes`, prune its volumes or change its project name casually.

Upgrade as a coordinated web/worker pair, reviewing upstream migration notes
and updating registry evidence. Restore a compatible snapshot if a migration
prevents rollback; reverting image tags alone is not a database rollback.

## Sources and validation limits

[sources.json](sources.json) records the source commit, exact multi-platform
digests, child manifests and build dates. The Langfuse images match upstream
commit `fe82bdc24d3bbaac919b20d8fe8708920a9a81a8` (November 19, 2026).
PostgreSQL 17.11, ClickHouse 26.3.62.3, Redis 7.4.11 and the October 9 Chainguard
MinIO build meet the seven-day age policy using the recorded metadata. The pinned
MinIO ARM image contains `sh`, `mc` and MinIO
`RELEASE.2026-09-22T19-25-18Z` (`df34868a88cc8c396807e04a7e220810b321bdaa`).
It runs as UID 65532; a fresh volume inherits `/data` as root-owned mode `0777`
from upstream, allowing that nonroot user to create the bucket. The volume is
private to this stack and must never be shared with unrelated containers.

Redis 7.4.11 uses RSALv2/SSPLv1; MinIO uses AGPLv3. Langfuse's core is MIT with
separately licensed enterprise directories; its full upstream license is
[preserved here](LICENSE.langfuse). MinIO CE's repository is archived; the
upstream-selected Chainguard package is retained for compatibility, with its
maintenance risk documented instead of silently substituting another service.

[validation.json](validation.json) records static assertions, ten synthetic
provisioning tests, the earlier isolated ARM MinIO proof and the deployed amd64
runtime checks. New-volume initialization, migrations, service health, owner
login, project authentication and synthetic ingestion/media passed. Image
signatures, vulnerability scans, backup/restore and public routing remain
unverified. No product trace instrumentation or external model access was added.

Primary references: [upstream Compose](https://github.com/langfuse/langfuse/blob/fe82bdc24d3bbaac919b20d8fe8708920a9a81a8/docker-compose.yml),
[self-hosting](https://langfuse.com/self-hosting/deployment/docker-compose),
[hardening](https://langfuse.com/self-hosting/configuration/hardening),
[headless initialization](https://langfuse.com/self-hosting/administration/headless-initialization),
[blob storage](https://langfuse.com/self-hosting/deployment/infrastructure/blobstorage),
and [health endpoints](https://langfuse.com/self-hosting/configuration/health-readiness-endpoints).
