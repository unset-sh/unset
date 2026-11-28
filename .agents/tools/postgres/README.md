# Local PostgreSQL access

The Microsoft PostgreSQL MCP `0.3.1` runs in a small, isolated container. It connects to the
existing `unset-sh-staging-review-postgres-1` development/test service at `127.0.0.1:5432`,
database `postgres`, as the dedicated `unset_agent_ro` role. It starts no database.

That service belongs to another local checkout of the same `unset-sh/unset` repository.
Its identity was verified through Compose labels, repository identity and PostgreSQL catalogs.
At setup, the database had only the `public` application schema and no application tables or
functions. [target.json](target.json) records the exact container and runtime image IDs.

## Run and verify

```sh
python3 .agents/tools/postgres/run.py --check
python3 .agents/tools/run.py postgres-mcp
```

The first command checks private-state permissions, the exact running database container and
the pinned runtime image. It does not connect to PostgreSQL. The central launcher uses
[run.py](run.py), which rejects a stopped/replaced target rather than selecting another service.
After a deliberate test-container reset, review and reprovision the role/target; do not blindly
replace the recorded ID or reuse an unrelated database password.

The MCP does not autoconnect. List its single profile, then use the returned `profileId` with
`postgres_mcp_connect`. The profile is named `unset-local-ro (env)`. The default database is
`postgres`; do not override it to another database.

Expose only these tools in clients:

- `postgres_mcp_list_connection_profiles`
- `postgres_mcp_connect`
- `postgres_mcp_disconnect`
- `postgres_mcp_query`
- `postgres_mcp_db_context`
- `postgres_mcp_get_server_capabilities`

Exclude `postgres_mcp_modify`, CSV/bulk-load tools, profile add/remove and metrics collection.
Metrics can include operational details beyond the initial catalog-only scope. Any additional
data access still needs an appropriate task and must avoid private user data in model context.

## Access boundaries

The role has no privileged attributes, memberships, schema/database creation or application
write grants. It has `CONNECT` to `postgres`, `USAGE` on `public`, and `SELECT` on the public
tables present at provisioning (none). It receives no automatic grants to future objects.
Review new schemas/tables before granting access. RLS bypass remains disabled.

The role defaults to read-only transactions, with 30-second statement/idle-transaction and
3-second lock timeouts. These defaults are not immutable security controls. PostgreSQL object
privileges and the MCP query tool's read-only transaction are the important controls. Standard
privileges inherited from `PUBLIC`, such as temporary-object/connect privileges, were not
changed for the existing service. This is not a general SQL sandbox.

**The environment profile has no supported `access_mode: ro` option in Microsoft `0.3.1`.**
The server's `modify` tool accepted a harmless `SELECT` probe, so the client allowlist above is
required. Do not describe this setup as upstream profile-level write blocking. Verification
confirmed that `query` rejects `CREATE TABLE` as read-only and that the role independently
cannot create a public-schema table even in a read-write transaction.

## Credentials and isolation

The newly generated password exists only in ignored
`.agents/tools/.state/postgres/mcp-credentials.json` (mode `0600`, parent directory `0700`).
The launcher checks ownership and permissions, reads that one file and passes the connection
string through the child environment, never command arguments or stdout. Docker administrators
can inspect a running container's environment; `--rm` removes that container's metadata on exit.
Do not copy this file into tracked configuration, screenshots, logs or chat.

Provisioning used an in-memory SCRAM verifier, disabled statement/error query logging in its
transaction and left existing roles/passwords unchanged. [grants.sql](grants.sql) records the
non-secret grants; it intentionally creates a disabled role first and fails if the role exists.
It is not an automatic reset/rotation script.

The runtime has its own normal container home and one environment profile. No host home,
Keychain, repository or credential-file mount is provided; existing global MCP profiles are
neither read nor changed. Its filesystem is read-only except for an 8 MiB temporary filesystem,
capabilities are dropped, privilege escalation is disabled and resources are bounded. Docker
logging and MCP telemetry are disabled. The container shares only the verified database
container's network namespace, so loopback reaches that database. TLS is disabled only for
this same-namespace local connection; this configuration is unsuitable for a remote homelab
or production endpoint without a separate review.

## Pinned runtime

[runtime.json](runtime.json) records the source URL, npm integrity and binary hash.
[Dockerfile](Dockerfile) uses the official Debian `trixie-20261104-slim` ARM64 digest and the
unchanged official Microsoft Linux ARM64 `0.3.1` executable. Both published before the
seven-day cutoff. The image contains the artifact's license and Debian's package notices.

Build context is `.agents/tools/.runtime/postgres-mcp-container/` and contains only Dockerfile,
the verified `postgres-mcp` executable and its published `LICENSE`:

```sh
docker build --network=none --platform linux/arm64 \
  --tag unset-postgres-mcp:0.3.1 .agents/tools/.runtime/postgres-mcp-container
```

Record and review the resulting immutable image ID before updating `target.json`; reproducible
source pins do not imply an identical locally generated image ID.

The npm artifact declares MIT and includes that license, but Microsoft's repository currently
describes the runtime as proprietary and the documentation as MIT. Preserve this upstream
license discrepancy rather than treating the entire runtime as confirmed MIT.

Sources: [Microsoft usage](https://github.com/microsoft/postgres-mcp/blob/main/USAGE.md),
[Microsoft license statement](https://github.com/microsoft/postgres-mcp#license),
[PostgreSQL 18 roles](https://www.postgresql.org/docs/18/sql-createrole.html),
[PostgreSQL grants](https://www.postgresql.org/docs/18/sql-grant.html).
