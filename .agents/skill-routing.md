# Shared skill routing

Folder guides add framework and domain skills. Links identify the canonical files; client-visible names
can differ. [The inventory](README.md) lists the remaining available skills.

| Task                                                                      | Read before proceeding                                                                                                                                                                                                                                                      | Tools when needed                                                                                                                                 |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture, boundaries, data ownership, contracts or deployment design  | [unset-architecture-review](skills/unset-architecture-review/SKILL.md), including its organisation principles/decision pointers. Use relevant Well-Architected methods without an AWS account or operational MCP.                                                           | Graphify for dependency impact; Serena research for symbols/callers. Context7 only after installed guidance leaves a version question unanswered. |
| New TypeScript workspace, build references or compiler upgrade            | [typescript-project-setup](skills/typescript-project-setup/SKILL.md), [typescript-build-references](skills/typescript-build-references/SKILL.md) or [typescript-update](skills/typescript-update/SKILL.md), respectively. An installed skill does not authorize an upgrade. | Pinned Bun and workspace compiler. Context7 only after the TypeScript skill leaves a version question unanswered.                                 |
| Strict TypeScript diagnostics or a strictness migration                   | [typescript-strict](skills/typescript-strict/SKILL.md); preserve runtime behaviour, config coverage and checks. Ordinary TypeScript edits do not require reconfiguring the workspace.                                                                                       | Workspace typecheck and lint; Serena research to trace the affected types.                                                                        |
| Authentication, authorization, untrusted input or sensitive data handling | [security-guidance](skills/security-guidance/SKILL.md), plus the affected folder's auth, data and protocol guidance.                                                                                                                                                        | Serena research for the trust path; scoped OpenFGA/database tools from the owning guide.                                                          |
| Security review of changed code                                           | [code-review-security](skills/code-review-security/SKILL.md); add the scoped API, web, infrastructure or agent review skill.                                                                                                                                                | Semgrep CE or ast-grep for a targeted rule/pattern; security profile when MCP access is useful.                                                   |
| Dependency vulnerabilities; Dependabot configuration/alerts               | [sca-audit](skills/sca-audit/SKILL.md); [dependabot](skills/dependabot/SKILL.md) for Dependabot work.                                                                                                                                                                       | Trivy for the selected lockfile/image; current GitHub app for advisory/Dependabot context.                                                        |
| Suspected credentials or secret-detection work                            | [secrets-scan](skills/secrets-scan/SKILL.md); report sanitized locations, never values.                                                                                                                                                                                     | Trivy secret scanning on the selected files; redact matches.                                                                                      |
| Human documentation                                                       | [org-documentation](../.claude/skills/org-documentation/SKILL.md); maintain it in the owning `docs/`.                                                                                                                                                                       | File/link checks and formatter; no MCP is required for a prose-only edit.                                                                         |

The `openfga` skill applies until N13, wherever a folder guide or specialist names it. After that the permission rules are
`may()` and each route's declared policy ([what changes, and when](../docs/current-status.md#rules-that-are-changing)).

If a client omits a skill from its native list, read the linked `SKILL.md` directly before the matching
work. Keep the bodies on demand; do not
paste the whole skill inventory into always-loaded instructions.

Tool names refer to the [launcher catalog](tools/launchers.json). Run standalone installed
CLIs from the repository root as `python3 .agents/tools/run.py <cli-id> ...`; `--check <tool-id>` only checks
local prerequisites. Run repository agent tools only through that launcher, never `npx`, `pnpm dlx` or
`bunx`. The Svelte MCP launcher id is `svelte`. Use the smallest relevant tool set.
The [profile files](tools/profiles/) group optional MCP servers; follow the
client activation instructions in tool setup and check authentication before relying on one. Native MCP
availability depends on the active client/session. Use existing authenticated GitHub app access; do not
start the inactive native GitHub MCP or AWS operations just because they are installed.

Context7 stays off until installed guidance leaves a version-specific question unanswered. A call sends the library name and a short question to context7.com, and no repository file, secret, or identifier. Use Serena for symbol navigation/refactoring and
Graphify for dependency-impact exploration when those questions need tools. Verify conclusions against
source. Select the scoped profile in [tool setup](tools/README.md); availability does not grant
private-source, production-data or remote-write access.
