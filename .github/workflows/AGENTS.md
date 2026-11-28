# GitHub Actions instructions

Apply the [root instructions](../../AGENTS.md). This folder owns product workflow callers;
shared CI, release and docs-export implementation belongs to `unset-sh/tooling`.

Use `platform-engineer` for delegated product CI caller changes and `dependency-auditor` for an
independent dependency assessment. Follow the [specialist guide](../../.agents/specialists/README.md);
shared workflow implementation remains with its existing repository owner.

## Task routing

Tool names and profiles refer to [the installed catalog](../../.agents/tools/README.md) and [profile files](../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                                   | Read                                                                               | Tools when needed                                                                               |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Editing/reviewing workflow events, permissions, checkouts or artifacts | [github-actions-hardening](../../.agents/skills/github-actions-hardening/SKILL.md) | Current authenticated GitHub app for workflow/status/log inspection; local YAML/source checks.  |
| Configuring Dependabot or handling its update/security policy          | [dependabot](../../.agents/skills/dependabot/SKILL.md)                             | Current GitHub app for alerts/PRs; local config validation. Native GitHub MCP remains inactive. |
| Reviewing dependency vulnerabilities or scanner findings               | [sca-audit](../../.agents/skills/sca-audit/SKILL.md)                               | Trivy on the selected lockfile/image and the current GitHub app for advisory context.           |
| Reviewing source/configuration for secret exposure                     | [secrets-scan](../../.agents/skills/secrets-scan/SKILL.md)                         | Trivy secret scan with sanitized findings; never upload raw secret matches.                     |

## Local rules

- Pin actions/shared workflows to reviewed full commits and images to digests; verify the referenced input/permission contract.
- Default permissions to none and grant per job. Review event, checkout, cache/artifact and token trust boundaries together; untrusted PR code never receives secrets or write credentials.
- Preserve required status names, affected-workspace/reverse-dependency selection and aggregate `ci` failure propagation.
- Preserve exact Bun-version verification, frozen installs and existing cache protections.
- Automated reviewers post findings only: no approval, merge, auto-merge or branch promotion. Production retains the owner's approval.
- Image publication is separate from deployment. Preserve source/digest/attestation linkage and environment review; account-feature failures are not permission to remove verification.
- Diagnose sanitized logs/source before retrying. A mutating release/deployment retry requires authorization for that action.

## Scanning changes

Trivy is not a CI integration merely because it is installed locally. For an approved integration, verify
Bun-lock support and pinned scanner inputs; cover dependencies, image digests, IaC and secret exposure.
Triage existing findings before gating actionable new high/critical vulnerabilities or confirmed exposed
secrets. Exceptions name finding/artifact, reason, owner, expiry and compensating control; preserve
redaction and appropriate SARIF/log/artifact visibility/retention.

## Completion checks

Check syntax, referenced revisions, events/permissions and affected required statuses.
For selection changes, run `bun test scripts/affected-workspaces.test.ts` from the root.
Run changed app/package checks as applicable and inspect hosted results before claiming CI passed.
