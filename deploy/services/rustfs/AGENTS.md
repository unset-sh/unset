# RustFS instructions

Apply the [deployment instructions](../../AGENTS.md) and selected environment guide.
RustFS is the current local/test storage fixture, not a finalized provider decision. Garage remains a
candidate; recheck MinIO maintenance before adoption. Celld uses object storage and is not an S3-store replacement.

## Task routing

Tool names and profiles refer to [the installed catalog](../../../.agents/tools/README.md) and [profile files](../../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                         | Read                                                                                    | Tools when needed                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Changing service wiring, bootstrap or health configuration   | [docker-compose-patterns](../../../.agents/skills/docker-compose-patterns/SKILL.md)     | Docker Compose validation; authorized health/S3 integration checks.                                      |
| Reviewing storage credentials, policies or exposure          | [code-review-security](../../../.agents/skills/code-review-security/SKILL.md)           | Read-only `rustfs` MCP in the storage profile for the local check bucket; Trivy for image/config review. |
| Choosing a storage provider or changing ownership boundaries | [unset-architecture-review](../../../.agents/skills/unset-architecture-review/SKILL.md) | Graphify/Serena for actual S3 consumers; synthetic compatibility tests on the authorized target.         |

Use official documentation matching the selected RustFS image; no dedicated RustFS skill is installed.

## Local rules

- Features use the object-store port/S3 adapter; RustFS URLs, credentials and behavior stay at the integration boundary.
- Current fixtures pin RustFS 1.0.7 by digest. An agent integration does not justify an upgrade or provider switch.
- Test consumers' S3 operations, errors, limits, signing and multipart behavior. Verify PDS compatibility separately; full S3 parity is not assumed.
- Preserve bucket bootstrap, public-access blocks, authentication and least privilege. Tests use synthetic objects and disposable buckets; no implied production-object/key access.
- Preserve disabled console/auxiliary protocols and startup update checks, network isolation and appropriate TLS.
- Review storage ownership/capacity, health, backup/restore and partial-failure recovery; process health alone is insufficient.
- RustFS MCP needs separate review of tools, data exposure and credentials. Skill installation grants no storage operations.

## Completion checks

Review Compose, bootstrap and healthcheck files with the selected environment.
Run root test Compose/API S3 integration checks only against an authorized disposable target.
Record the consumer/PDS/version actually tested, bucket readiness and remaining compatibility/recovery gaps.
