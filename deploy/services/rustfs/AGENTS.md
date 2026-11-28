# AGENTS.md: RustFS

Read the [deployment instructions](../../AGENTS.md) and relevant environment guide. RustFS is an evaluated storage option, currently configured as a local/test fixture; the object-storage decision is not finalized. Garage remains an object-store candidate; recheck MinIO's maintenance status before considering adoption. Celld is a separate possible integration that uses object storage, not an S3 store replacement. Do not silently switch providers.

## Rules

- Application features use the object-store port and S3 adapter. RustFS-specific configuration and fixtures stay at the deployment/integration boundary; do not leak provider URLs, credentials or behaviours into product rules.
- Check the selected image/version and official RustFS documentation before changing installation, startup or configuration. Current fixtures use 1.0.7 by digest; do not upgrade merely for an agent integration.
- Verify the S3 operations, error behaviour, object limits and signing/multipart semantics actual consumers need. Compatibility with the selected PDS must be tested separately from the application's S3 adapter; do not assume full S3 parity.
- Preserve bucket bootstrap, public-access blocking, authentication and least-privilege policies. Use synthetic objects and disposable buckets for tests. Never read production objects or expose access keys to an agent by implication.
- Keep console and auxiliary protocols disabled unless explicitly reviewed. Preserve network isolation, appropriate TLS and disabled startup update checks in the current configuration.
- Review persistent storage ownership, capacity, health/monitoring, backup and restore, and recovery from partial failure. A healthy process alone does not prove bucket readiness or recoverability.
- RustFS MCP is a separate permission decision. Inventory its read/write/admin tools, data exposure and credentials before configuration. Start with a bounded disposable/read-only scope; a skill installation does not authorize storage operations.

## Verification

Inspect this service's compose, bootstrap and healthcheck files together with the selected environment. Root test Compose and API S3 integration tests exercise the current fixture. Starting it, creating buckets or running write tests requires an authorized disposable environment. Record what was tested, including the consumer/PDS/version, and what remains unverified.
