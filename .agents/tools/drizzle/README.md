# Drizzle v1 and MCP

The user approved the coordinated upgrade to **Drizzle ORM and Kit `1.0.0-rc.6`** on 2026-11-27. Both
packages are installed and pinned in the owning manifests and root lockfile. This is an explicitly approved
release candidate, not the npm stable channel. Future upgrades need their own scope.

These tools run on their own Bun `1.4.5`, apart from the application's Bun in `.bun-version`, until a verified
newer one is installed here. Its official release archive checksum was verified before installation in ignored
`.agents/tools/.runtime/bun/`. The provenance record is `bun-1.4.5.provenance.json` there. Bun was
released November 19 and Drizzle RC6 November 20, 2026.
No global runtime or settings changed.

## Why both packages changed

The previous ORM `0.45.4` and Kit `0.31.11` remain npm's stable tags at review time. Stable Kit has no MCP
command. RC6 Kit requires ORM `>=1.0.0-rc.5`; a separate RC Kit does not establish compatibility with stable
project schemas/history. Sources: [Kit metadata](https://registry.npmjs.org/drizzle-kit),
[ORM metadata](https://registry.npmjs.org/drizzle-orm). Kit is MIT; ORM is Apache-2.0.

Nine migrations were converted to v1 folders with every SQL byte and original millisecond identity
preserved. Names retain their ordinals so same-second migrations keep their order. The runner checks
legacy history before Drizzle upgrades its ledger; an outer transaction covers that upgrade and pending
SQL. Better Auth stays at `1.7.30` with its official `relations-v2` adapter and generated schema.
See [migration workflow and compatibility](../../../apps/api/docs/drizzle-migrations.md).

## MCP scope and startup

The RC6 entry point is `apps/api/node_modules/drizzle-kit/bin.js`, launched from `apps/api`. Use the
central [tool launcher](../README.md), without an unpinned download. The client allowlist permits only
`check` and `export` for repository schema/history inspection. The installed
[Drizzle skill](../../skills/drizzle/SKILL.md) does not authorize every operation it describes.

The server advertises seven tools. The other five remain denied: `generate` writes files; `up` rewrites
snapshots; `push` changes a database; `fix_conflicts` deletes migration branches; `pull` writes files and,
with `init: true`, database history despite its static non-destructive annotation. Never bypass Unset's
runner with `drizzle-kit migrate` or `push`.
[Pinned tool contract](https://github.com/drizzle-team/drizzle-orm/blob/f163324decffcc67b47c6f3dda43ca7bb5aaec49/drizzle-kit/MCP.md).

Startup requires Bun `--no-env-file` **and** `DOTENV_CONFIG_PATH=/dev/null`: Kit independently loads
`dotenv/config`. MCP mode suppresses dotenv output but does not prevent loading. The central wrapper
removes ambient database/dotenv-vault variables and forwards no database credentials. Config/schema
files remain executable project code; annotations alone are not access controls.

## Verification and limits

All nine SQL hashes match their pre-upgrade values. The drift command reports `no_changes` on a copy.
The complete API check passes under Linux with Bun `1.4.5`: **865 tests, zero failures** after merging
the runtime OpenAPI changes, plus type, dependency-boundary, auth/schema drift and live OpenAPI/Eden
contract checks. This is a fresh merged-state run, separate from the original 863-test upgrade check. The PostgreSQL/auth subset
covers old-ledger identity, checksum refusal, rollback, concurrency, role isolation and
UUID/date/boolean/affected-row behavior. The merged production API image also builds, reads all nine packaged
migrations and serves the OpenAPI 3.1.2 document with networking disabled and a read-only filesystem.
Tests used dedicated disposable PostgreSQL, OpenFGA and RustFS
fixtures; existing local/homelab databases were not targets.

The macOS run passed 860 tests; three egress fixtures require Linux-style `127/8` loopback aliases.
OpenSSL 3 is also required for the disposable TLS fixtures. No tests were skipped or weakened; the full
Linux run verifies those cases.

MCP initialization/listing succeeds and Codex exposes only `check`/`export`. No MCP schema/database
operation performed the upgrade. No deployment or live migration occurred. Production backup/restore
and deployment behavior still require authorized verification. The implementation follows the pinned
migrator source: Kit `up` converts local files; the application migrator changes the database ledger.
