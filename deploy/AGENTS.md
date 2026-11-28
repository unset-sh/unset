# AGENTS.md: deploy

Read the [root instructions](../AGENTS.md), [deploy guide](README.md) and the relevant environment/service instructions before changing deployment definitions.

## Structure and runtime

- Keep `services/<name>/` grouped by service and `environments/<env>/` for selection and wiring. Do not create parallel Docker/Podman trees. An adopted runtime-specific file sits beside its service.
- This directory started clean under org-0023. Reuse from the old deployment repository needs a reviewed copy with source provenance.
- Root `compose.yaml` supplies disposable test dependencies; it is not a deployed environment.
- Docker is the current local/test runtime. Podman is the intended staging/production direction, but checked-in staging presently uses Docker Engine/Compose, and Podman's Compose `include` support is unverified. Surface the gap and validate compatibility before proposing migration. Quadlet, Ansible and OpenTofu are not implemented here yet.

## Operations and security

- Separate inspection/validation/planning from pulls, starts, restarts, provisioning, migrations and deployments. A configuration check does not authorize those operations or prove deployment success.
- Pin images by digest, verify source revisions and attestations, and keep producer image builds in their apps. Preserve shared workflow ownership in `unset-sh/tooling`.
- Store secret references only. Alex supplies staging/production secrets and certificates; do not create, read, copy, rotate or print those private values. Never render expanded secret configuration into logs or reports.
- Staging/production configuration requires Alex's review. Production deployment, destructive infrastructure/database actions, irreversible migration and security/privacy weakening require explicit approval.
- Use least privilege, restricted networks/ports, appropriate runtime users, resource limits and explicit persistent-volume ownership. Keep administrative surfaces closed by default. Do not weaken TLS verification or widen a listener to make an experiment work.
- Preserve deployment order, schema compatibility, health/readiness checks and failure recovery. For stateful changes, document backup/restore evidence and rollback limits before rollout; an image rollback does not reverse data changes.
- Logs and telemetry must omit secrets, private messages and unnecessary user identifiers. Use OpenTelemetry only through an explicitly implemented, privacy-aware integration; do not claim it is configured today.
- Future Ansible/OpenTofu work must review inventory/state, provider pins, credentials, plan/diff and recovery before an approved apply. Do not create empty infrastructure folders just to match a suggested layout.

## Guidance for planned infrastructure

- Podman adoption must validate rootless user/UID mappings, networks, volume permissions, resource limits and secrets. If Quadlet/systemd is selected, test startup ordering, restart behaviour, updates and rollback on the target Linux host. Compose compatibility is not evidence that these operational properties are equivalent.
- Use OpenTofu's `tofu` commands and documentation for modules, providers, validation, plans, drift, imports and migrations. State and saved plans can contain secrets; protect storage, locking and access. Preparing a plan does not authorize apply, state editing or deletion.
- Ansible changes need scoped inventories, idempotent roles/tasks, reviewed collection pins and recovery procedures. Review check/diff output for secrets; check mode cannot prove every task safe or predict every change. Executing a playbook against a host requires authorization for that target and action.
- Linux operations cover SSH access, users/permissions, firewall, updates, systemd, filesystems, backups and incident recovery. Preserve a tested access/recovery path before changing remote login or network controls.
- An approved OpenTelemetry integration should define useful metrics, traces, service health and alerts, with bounded retention and access. Verify redaction before enabling exporters; do not capture private message contents, session secrets or unnecessary user identifiers.

## Verification

Use the relevant environment's documented configuration-validation command with the operator's prepared inputs; do not read secret files to perform an audit. Check image references, mounts, ports, network memberships and service health contracts. Test runtime compatibility in a disposable environment only when starting it is authorized. Report what was actually validated and remaining prerequisites.
