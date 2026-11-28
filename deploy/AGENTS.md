# Deployment instructions

Apply the [root instructions](../AGENTS.md). Before changing a service or environment, read its README
and the [deployment guide](README.md); establish the target and current runtime before operating it.

Use `platform-engineer` for delegated service, image or topology work. Coordinate agent-service/MCP
integration with `agent-tooling-engineer`, and request `architecture-reviewer` for consequential
boundary changes. Follow the [specialist guide](../.agents/specialists/README.md); role selection
preserves the existing target and deployment authorization.

## Task routing

Tool names and profiles refer to [the installed catalog](../.agents/tools/README.md) and [profile files](../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                                 | Read                                                                                                        | Tools when needed                                                                                                                               |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Changing Compose services, networks, health checks or volumes        | [docker-compose-patterns](../.agents/skills/docker-compose-patterns/SKILL.md)                               | Docker Compose config validation and authorized service inspection; never print expanded secret settings.                                       |
| Introducing a containerized development/service layout               | [docker-project-foundations](../.agents/skills/docker-project-foundations/SKILL.md)                         | Docker/Compose CLI with the selected disposable target.                                                                                         |
| Changing Dockerfiles, image layers or build contexts                 | [docker-build-strategies](../.agents/skills/docker-build-strategies/SKILL.md)                               | Docker build/inspection; Trivy for image/package findings.                                                                                      |
| Removing/resetting Docker resources                                  | [docker-destructive-guardrails](../.agents/skills/docker-destructive-guardrails/SKILL.md)                   | Docker inspection first; only the explicitly authorized resources may be removed.                                                               |
| Reviewing supported IaC for exposure, privileges or secret handling  | [iac-security-review](../.agents/skills/iac-security-review/SKILL.md)                                       | Trivy configuration scanning and targeted Semgrep CE rules; validate findings against actual exposure.                                          |
| Changing deployment boundaries, storage ownership or recovery design | [unset-architecture-review](../.agents/skills/unset-architecture-review/SKILL.md)                           | Graphify and Serena research for code impact; current service/config evidence for runtime claims.                                               |
| Changing Langfuse or its instrumentation/data access                 | [langfuse](../.agents/skills/langfuse/SKILL.md), [service guide](services/langfuse/README.md)               | `langfuse-project` in the observability profile exposes verified reads; `langfuse-docs` supplies reference. Writes need separate authorization. |
| Reviewing DeepWiki/RAG/provider data flow                            | [llm-risk-assess](../.agents/skills/llm-risk-assess/SKILL.md), [service guide](services/deepwiki/README.md) | Private DeepWiki API/cache and local model metadata; hosted `deepwiki` MCP is for public repositories only.                                     |
| Explicitly authorized synthetic prompt-injection testing             | [prompt-injection-test](../.agents/skills/prompt-injection-test/SKILL.md)                                   | The explicitly selected isolated test harness; no production prompts, credentials or unbounded model calls.                                     |

For RustFS/Traefik work, also read that service's scoped instructions. Use pinned official documentation
for Ansible, OpenTofu, Podman and service-specific gaps; installed guidance does not authorize tool connections.

## Layout and runtime

- Keep reusable definitions in `services/<name>/`, selection/wiring in `environments/<env>/`, and any adopted runtime-specific file beside its service. Preserve reviewed provenance for copies from the old deployment repository.
- Root `compose.yaml` supplies disposable test dependencies. It is separate from deployed environments.
- Docker is current local/test runtime; checked-in staging also uses Docker Engine/Compose. Podman remains the intended direction, with Compose `include` support unverified. Quadlet, Ansible and OpenTofu are not implemented here.
- Podman adoption needs verification of rootless users/UIDs, volume permissions, networks, secrets and `include`. Quadlet/systemd additionally needs target-host startup/restart/reboot behavior; Compose validation proves none of these.

## Operations and trust

- Separate configuration validation from pulls, starts, provisioning, migrations and deployments. Act within authorization for the selected target; staging/production configuration needs Alex's review.
- Pin images by digest and verify source/signature/attestation claims separately. Producer images stay in their apps; shared workflow implementation stays in `unset-sh/tooling`. Image publication is not deployment.
- Commit secret references only. Alex supplies staging/production credentials and private keys unless explicitly authorizing scoped provisioning; never print expanded Compose or container environments containing them.
- Preserve least privilege, private administrative surfaces, restricted networks/ports, storage ownership and resource limits. Keep certificate-chain/hostname verification and an available access/recovery path.
- For stateful changes, verify deployment order, schema compatibility, backup/restore and partial-failure recovery. An image rollback does not reverse data changes.
- Ansible changes require scoped inventory, pinned collections, idempotent tasks and recovery; check/diff can reveal secrets and cannot prove safe execution. OpenTofu work uses `tofu`, reviewed providers and a plan; state/saved plans may contain secrets and do not authorize apply.
- Observability needs explicit integration, masking, retention/access controls, bounded signals and sampling. Never capture private messages, sessions or unnecessary identifiers; do not claim OpenTelemetry is active from instructions alone.
- DeepWiki's UI gate is not backend authorization. Preserve its SSH/no-published-port boundary and review external model data flow separately from local embeddings. Langfuse has dedicated data, networks and credentials; instrumentation is a separate privacy decision.

## Completion checks

Use the selected environment/service's documented configuration command with prepared inputs; avoid
reading secret contents. Check images, mounts, ports, network membership and health contracts together.
For authorized runtime changes, verify actual readiness, trust rejection, rollback and recovery on the target.
Report configuration-only evidence separately from observed service behavior and remaining prerequisites.
