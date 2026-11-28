# AGENTS.md: GitHub Actions

Read the [root instructions](../../AGENTS.md). This folder owns project workflow callers; shared CI, release and documentation-export implementation belongs to `unset-sh/tooling`.

## Rules

- Pin actions and shared workflows to reviewed full commits, and images to digests. Validate the exact referenced workflow inputs and permission contract before changing a caller.
- Default permissions to none and grant each job only what it needs. Do not expose secrets or write tokens to untrusted pull-request code; inspect event, checkout and artifact trust boundaries together.
- Preserve required status names, affected-workspace/reverse-dependency selection and the aggregate `ci` result. A skipped job must not substitute for a failed required check.
- Preserve exact Bun-version verification, frozen dependencies and current cache protections. Review cache/artifact reuse across trust boundaries before enabling it.
- Automated reviewers post findings only; they must not approve, merge, enable auto-merge or promote branches. Production actions retain the owner's approval boundary.
- Image publication is not deployment. Preserve source/digest/attestation linkage and environment review; never claim a service was deployed because its image built.
- Diagnose from workflow files and sanitized logs first. Do not retry a mutating workflow, release or deployment without authorization for that action.

## Proposed security scanning

Trivy is not configured by these instructions. An approved integration should cover application dependencies, image digests, IaC and secret exposure, with verified Bun-lock support and pinned scanner inputs. Establish triage for existing findings before adding a gate for actionable new high/critical vulnerabilities and confirmed exposed secrets. An exception records finding/artifact, reason, owner, expiry and compensating control; no blanket suppression. Redact secret matches and scope SARIF/log/artifact visibility and retention.

## Verification

Check workflow syntax, referenced tooling revisions, event/permission boundaries and affected required statuses. Use `bun test scripts/affected-workspaces.test.ts` from the root when selection changes. Other checks follow the changed app/package's instructions. Record which local and remote checks actually ran; reviewing YAML does not prove the hosted workflow passed.
