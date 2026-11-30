# Specialist routing

Seventeen specialist definitions are available for Codex and Claude: ten original Unset engineering roles
and seven preserved upstream roles. Select the role whose trigger matches the assigned responsibility.
The main agent coordinates the task and integrates the results.

## Shared working contract

1. Read the root and affected scoped `AGENTS.md` files, then the skills selected by the role's task conditions.
   Paths inside prompts are repository-relative. Existing user authorization and repository boundaries apply.
2. Establish the deliverable and assigned files before editing. Keep one writer per file or migration area;
   hand cross-owner changes back to the coordinator. Independent source investigations can run concurrently.
3. Use the smallest relevant tool set from the [launcher catalog](../tools/launchers.json) and
   [profiles](../tools/profiles/). Tool preferences in a prompt are routing guidance, not enforced isolation.
   Optional profiles need client activation and their stated target/access; report unavailable capabilities.
4. Preserve the current model and permission settings. These new definitions inherit the parent settings;
   they do not activate services, provision access, spend provider budgets or authorize a deployment.
5. Write a generated report or survey to `.agents/artifacts/`. Do not put that file in the
   application tree or the repository root.
6. Complete the owning guide's affected checks. Return changed paths or findings, evidence, unresolved
   assumptions and the next handoff. Distinguish source review, automated checks and observed runtime behavior.
   The coordinator selects an independent reviewer where the change needs one.

Use a specialist for a useful bounded assignment. Routine edits can stay with the main agent. Reading a
skill remains required when its condition matches, whether or not a specialist is dispatched.

## Engineering roles

Each name links to its canonical Claude definition; the equivalent Codex definition is in `codex/`.
Read the role body for conditional skill paths and completion checks.

| Specialist                                                 | Trigger / ownership                                                                       | Main skills                                                                                           | Tools when needed                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [architecture-reviewer](claude/architecture-reviewer.md)   | Boundaries, data authority, contracts and deployment trade-offs; advisory decision        | `unset-architecture-review`; relevant `aws-well-architected-review` methods                           | Graphify, Serena research. Context7 only after installed guidance leaves a version question unanswered. AWS methodology needs no operational account |
| [api-engineer](claude/api-engineer.md)                     | API routes, operations, adapters and Eden/OpenAPI contracts                               | `elysiajs`, `openfga`, `scalar-api-reference`; conditional TypeScript/security guidance               | Serena, Better Auth docs, Bun contract checks. Context7 only after the Elysia skill leaves a version question unanswered |
| [authorization-engineer](claude/authorization-engineer.md) | Permissions, relationships, visibility and tuple synchronization                          | `openfga`, `security-guidance`; scoped security/architecture review                                   | `fga` CLI, OpenFGA tests, documentation-only `openfga-docs`                          |
| [data-engineer](claude/data-engineer.md)                   | Schema, queries, migration mechanics, transactions and cache consistency                  | `drizzle`, `postgresql-best-practices`; `valkey` for caching                                          | Drizzle check/export, read-only PostgreSQL profile, disposable fixtures              |
| [git-engineer](claude/git-engineer.md)                     | Branches, commits, pull requests, merges, and cleanup of merged branches                 | Repository git rules in `AGENTS.md` and `working.md`. No general git skill pack is installed.         | `git` and `gh`. Delete a remote branch only after its pull request is merged.        |
| [atproto-engineer](claude/atproto-engineer.md)             | Lexicons, XRPC, identifiers, PDS records and protocol compatibility                       | `lex-setup`, `lex-schema`, `lex-data`, `lex-client`                                                   | Package generators/checks, adapter tests. Context7 only after official protocol references leave a version question unanswered. No AT Protocol MCP is configured |
| [design-system-engineer](claude/design-system-engineer.md) | Shared visual/component contracts, tokens, themes and approved brand/UI SDK work          | `shadcn-svelte`, `ui-sdk`, Svelte skills; TanStack for relevant tables                                | Svelte analyzer, shadcn CLI, one browser controller                                  |
| [platform-engineer](claude/platform-engineer.md)           | Images, Compose, service topology, health and repository CI callers                       | Docker skills, `iac-security-review`, `github-actions-hardening`; relevant GitHub/Dependabot guidance | Docker/Compose, Trivy, current GitHub app, scoped storage inspection                 |
| [browser-qa](claude/browser-qa.md)                         | Reproduction and acceptance of user flows, responsive states, keyboard/focus and failures | `playwright-cli`; applicable Svelte/security guidance                                                 | Playwright or Chrome DevTools, existing checks; one controller per session           |
| [agent-tooling-engineer](claude/agent-tooling-engineer.md) | First-party instructions, specialists, MCP adapters, discovery and evaluation plumbing    | `writing-for-agents`, applicable MCP build/review skills; `langfuse` for its integration              | Export/integrity checks, scoped handshakes, Langfuse read tools                      |

API owns the operation; authorization owns permission semantics; data owns persistence mechanics.
Each changed API route still follows OpenFGA guidance. Design-system engineering owns shared contracts;
the existing Svelte editor handles assigned component implementation and framework validation. The architect
reviews consequential decisions; the main agent retains coordination.

## Existing upstream roles

Vendor files stay unchanged. `svelte-file-editor` allow-lists Read, Grep, Glob, Edit, Write, the `svelte`
MCP tools, and Bash only for `python3 .agents/tools/run.py svelte`; the other upstream bodies stay unchanged.

| Specialist                                                     | Trigger                                                             | Skills                                                                                  | Tools when needed                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [svelte-file-editor](claude/svelte-file-editor.md)             | Create, edit or review Svelte components/modules                    | `svelte-code-writer`, `svelte-core-bestpractices`                                       | Svelte analyzer/docs; scoped browser checks                                   |
| [code-security-reviewer](claude/code-security-reviewer.md)     | Review code and web trust boundaries                                | `secrets-scan`, `code-review-security`, `web-security-review`                           | Serena, Semgrep CE, ast-grep, local secret scan                               |
| [api-security-reviewer](claude/api-security-reviewer.md)       | Independently assess API authentication, authorization and exposure | `api-security-review`                                                                   | Source/contract checks, `fga`, scoped scanner rules                           |
| [dependency-auditor](claude/dependency-auditor.md)             | Vulnerability, dependency and supply-chain assessment               | `sca-audit`                                                                             | Trivy, lockfiles, current GitHub app                                          |
| [ai-security-assessor](claude/ai-security-assessor.md)         | Review agent permissions, MCP servers or LLM/RAG integration        | `agent-security-audit`, `mcp-server-review`, `llm-risk-assess`, `prompt-injection-test` | Relevant source/scanner tools; active testing only within its approved target |
| [security-team-lead](claude/security-team-lead.md)             | Coordinate a broad security assessment and consolidate findings     | `securability-engineering-review` plus relevant reviewers                               | Scoped research/scanning; native delegation availability must be checked      |
| [mobile-security-reviewer](claude/mobile-security-reviewer.md) | Native Android/iOS source review when such code exists              | `mobile-code-review`                                                                    | Source review and authorized platform checks                                  |

Claude grants for these six security reviewers are Read, Grep and Glob. The code reviewer
also grants `Bash(semgrep:*)` and `Bash(python3 .agents/tools/run.py:*)`. The dependency
auditor also grants `Bash(trivy fs:*)` and `Bash(python3 .agents/tools/run.py:*)`. Unscoped Bash
and WebFetch are not granted. Codex roles disable `shell_tool` because that format has no
command allowlist. The Svelte editor is unchanged.

## Overlapping roles: defaults

Where two roles could take a task, start with the default below and add the second only when the task has
that second part. Several roles on one task is normal: name a lead and the helpers, and keep one writer per file.

| Task | Default | Add when |
| --- | --- | --- |
| Review changed code for security | `code-security-reviewer` | `api-security-reviewer` for routes, authentication or exposure; `ai-security-assessor` for agent, MCP or LLM code; `security-team-lead` only for a broad assessment that needs several reviewers consolidated |
| Dependencies | `dependency-auditor` for advisories and supply chain | `platform-engineer` when the change is an image or CI pin |
| Svelte or UI work | `svelte-file-editor` for the component code | `design-system-engineer` when a token, theme or shared component contract changes; `browser-qa` to verify the result in a browser |
| Permission change | `authorization-engineer` | `api-engineer` for the route that enforces it; `api-security-reviewer` for an independent review |
| Schema or query change | `data-engineer` | `api-engineer` when the response contract changes |

## Client discovery and maintenance

Canonical definitions live in `claude/` and `codex/`. Native `.claude/agents/*.md` and
`.codex/agents/*.toml` are byte-identical real-file exports; update both central/client copies and
[manifest hashes](../installed-skills.json) together. The ten original roles have matching prompt bodies
in both formats, inherit their parent model, and read skills conditionally through explicit file paths.
They do not preload the entire skill catalog or override permissions/worktree behavior.

Static verification covers formats, exports, source/skill paths and routing walkthroughs. It does not
prove automatic delegation, model behavior or client-enforced tool restrictions. Confirm the definitions
in a fresh client session before relying on native dispatch. Cursor's skill links remain separate;
no Cursor specialist export or runtime dispatch is claimed. Existing upstream role metadata remains as
recorded in the manifest, including the security lead's unverified delegation capability.
