# Specialist routing

Twenty-four specialist definitions are available for Codex and Claude: seventeen original Unset engineering roles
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
4. Models are set in each Claude definition: Haiku for `git-engineer`; Sonnet for `pr-shepherd`, `web-engineer`, `svelte-file-editor`, `atproto-engineer`,
   `design-system-engineer`, `platform-engineer`, `browser-qa`, `agent-tooling-engineer`, `code-reviewer`, `test-engineer`, `e2e-engineer`, `documentation-engineer`, `web-designer` and the security
   reviewers; Opus for `api-engineer`, `data-engineer`, `authorization-engineer` and `architecture-reviewer`.
   Codex roles inherit the parent model. No definition activates services, provisions access, spends
   provider budgets or authorizes a deployment.
5. Write a generated report or survey to `.agents/artifacts/`. Do not put that file in the
   application tree or the repository root.
6. Complete the owning guide's affected checks. Return changed paths or findings, evidence, unresolved
   assumptions and the next handoff. Distinguish source review, automated checks and observed runtime behavior.
   The coordinator selects an independent reviewer where the change needs one.

7. Check fit first. Every role's definition opens with a fit check that ends in a "Not for" line. If the task mainly
   belongs to another role, stop and reply `HANDBACK: <role> — <reason>` and nothing else, without Ponytail's
   closing lines, so a wrong choice costs one short turn. The coordinator then re-dispatches.

Use a specialist for a useful bounded assignment. Routine edits stay with the main agent. A specialist does its
own job and never re-delegates. Ponytail's rules reach every specialist through its SubagentStart hook.

## Engineering roles

Each name links to its canonical Claude definition; the equivalent Codex definition is in `codex/`.
Read the role body for conditional skill paths and completion checks.

| Specialist                                                 | Trigger / ownership                                                                       | Main skills                                                                                           | Tools when needed                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [architecture-reviewer](claude/architecture-reviewer.md)   | Boundaries, data authority, contracts and deployment trade-offs; advisory decision        | `unset-architecture-review`; relevant `aws-well-architected-review` methods                           | Graphify, Serena research. AWS methodology needs no operational account |
| [api-engineer](claude/api-engineer.md)                     | API routes, operations, adapters, Eden/OpenAPI contracts, and authentication and sessions | `elysiajs`, `openfga`, `scalar-api-reference`; conditional TypeScript/security guidance               | Serena, Better Auth docs, Bun contract checks |
| [authorization-engineer](claude/authorization-engineer.md) | Permissions, relationships, visibility and tuple synchronization                          | `openfga`, `security-guidance`; scoped security/architecture review                                   | `fga` CLI, OpenFGA tests, documentation-only `openfga-docs`                          |
| [data-engineer](claude/data-engineer.md)                   | Schema, queries, migration mechanics, transactions and cache consistency                  | `drizzle`, `postgresql-best-practices`; `valkey` for caching                                          | Drizzle check/export, read-only PostgreSQL profile, disposable fixtures              |
| [git-engineer](claude/git-engineer.md)                     | Branches, commits, pull requests, and cleanup of merged branches; merging goes to `pr-shepherd` | The Git section of `AGENTS.md`. No general git skill pack is installed.         | `git` and `gh`. Delete a remote branch only after its pull request is merged.        |
| [atproto-engineer](claude/atproto-engineer.md)             | Lexicons, XRPC, identifiers, PDS records and protocol compatibility                       | `lex-setup`, `lex-schema`, `lex-data`, `lex-client`                                                   | Package generators/checks, adapter tests. No AT Protocol MCP is configured |
| [design-system-engineer](claude/design-system-engineer.md) | Shared visual/component contracts, tokens, themes and approved brand/UI SDK work          | `shadcn-svelte`, `ui-sdk`, Svelte skills, `ui-ux-pro-max` (persists only into `packages/brand`); TanStack for relevant tables                                | Svelte analyzer, shadcn CLI, one browser controller                                  |
| [platform-engineer](claude/platform-engineer.md)           | Images, Compose, service topology, health and repository CI callers                       | Docker skills, `typescript-project-setup`, `typescript-update`, `iac-security-review`, `github-actions-hardening`; relevant GitHub/Dependabot guidance | Docker/Compose, Trivy, current GitHub app, scoped storage inspection                 |
| [browser-qa](claude/browser-qa.md)                         | Reproduction and acceptance of user flows, responsive states, keyboard/focus and failures | `playwright-cli`; applicable Svelte/security guidance                                                 | Playwright or Chrome DevTools, existing checks; one controller per session           |
| [agent-tooling-engineer](claude/agent-tooling-engineer.md) | First-party instructions, specialists, MCP adapters, discovery and evaluation plumbing    | `writing-for-agents`, applicable MCP build/review skills; `langfuse` for its integration              | Export/integrity checks, scoped handshakes, Langfuse read tools                      |
| [pr-shepherd](claude/pr-shepherd.md)                       | Keep open PRs current with staging, fix housekeeping failures, order and enqueue ready PRs | None; the Git section of `AGENTS.md`                                                         | `git`, GitHub tools. Merges only through the merge queue, never into `main`           |
| [code-reviewer](claude/code-reviewer.md)                   | Read-only review of a PR or diff; loads the framework skill for each touched area         | Svelte, shadcn-svelte, `elysiajs`, `drizzle`, `openfga`, `lex-*`, `typescript-*`, OWASP skills       | Serena research, `git diff`. Edit, Write and NotebookEdit are disallowed              |
| [test-engineer](claude/test-engineer.md)                   | Unit and integration tests on the disposable Postgres, OpenFGA, Valkey and RustFS stack   | `openfga`, `drizzle`, `postgresql-best-practices`, `valkey`, `elysiajs`, `typescript-strict`         | Bun and Vitest, `fga` read-only wrapper, root `compose.yaml`                          |
| [e2e-engineer](claude/e2e-engineer.md)                     | Repeatable Playwright tests of web flows; asks before adding the dependency               | `playwright-cli`, Svelte, `shadcn-svelte`, `web-security-review`                                      | Playwright MCP or CLI, local stack. One controller per session                        |
| [web-engineer](claude/web-engineer.md)                     | SvelteKit routes, load functions, form actions, hooks, web sessions and the web backend adapter | Svelte skills, `web-security-review`, `security-guidance`, `valkey`, `openfga` | Svelte analyzer, Bun and Vitest in `apps/web` |
| [web-designer](claude/web-designer.md)                     | Page and flow design, UX and WCAG 2.2 AA review; read-only, hands brand gaps to design-system-engineer | `shadcn-svelte`, `ui-sdk`; design stack `frontend-design`, `impeccable`, `ui-ux-pro-max`, `writing-guidelines`, `web-design-guidelines` | Playwright or Chrome DevTools to observe; Figma MCP and the design skills where the client has them |
| [documentation-engineer](claude/documentation-engineer.md)| READMEs, guides, `docs/`, docs-site pages, the Starlight site and its deployment, and the DeepWiki generator            | `.claude/skills/org-documentation`, `writing-guidelines`, `writing-for-agents`                                            | Format and link checks, Serena; self-hosted DeepWiki only, through the tunnel with `DEEPWIKI_PROXY_PASSWORD` including its local-model Ask (the hosted `deepwiki` MCP is disallowed). No external generation without Alex's approval; `deepwiki-generation` MCP to prepare, start within an approved budget, monitor and read runs |


API owns the operation; authorization owns permission semantics; data owns persistence mechanics.
Each changed API route still follows OpenFGA guidance. Design-system engineering owns shared contracts;
the web engineer owns SvelteKit server code; the Svelte editor handles assigned component implementation and
framework validation. The implementer writes the tests for its own change; the test engineer fills gaps. The architect
reviews consequential decisions; the main agent retains coordination. Documentation engineering owns
page plans, selected documentation/source inputs and their improvement from output reviews; agent tooling
owns the MCP implementation.

## Existing upstream roles

The vendor files stay unchanged. The definitions here keep each upstream body and add a fit check and a
repository-context paragraph. `svelte-file-editor` allow-lists Read, Grep, Glob, Edit, Write and the `svelte`
MCP tools, with no Bash.

| Specialist                                                     | Trigger                                                             | Skills                                                                                  | Tools when needed                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [svelte-file-editor](claude/svelte-file-editor.md)             | Create, edit or review Svelte components/modules                    | `svelte-code-writer`, `svelte-core-bestpractices`                                       | Svelte analyzer/docs; scoped browser checks                                   |
| [code-security-reviewer](claude/code-security-reviewer.md)     | Review code and web trust boundaries                                | `secrets-scan`, `code-review-security`, `web-security-review`                           | Serena, Semgrep CE, ast-grep, local secret scan                               |
| [api-security-reviewer](claude/api-security-reviewer.md)       | Independently assess API authentication, authorization and exposure | `api-security-review`                                                                   | Source/contract checks, `fga`, scoped scanner rules                           |
| [dependency-auditor](claude/dependency-auditor.md)             | Vulnerability, dependency and supply-chain assessment               | `sca-audit`                                                                             | Trivy, lockfiles, current GitHub app                                          |
| [ai-security-assessor](claude/ai-security-assessor.md)         | Review agent permissions, MCP servers or LLM/RAG integration        | `agent-security-audit`, `mcp-server-review`, `llm-risk-assess`, `prompt-injection-test` | Relevant source/scanner tools; active testing only within its approved target |
| [security-team-lead](claude/security-team-lead.md)             | Coordinate a broad security assessment and consolidate findings     | `securability-engineering-review` plus relevant reviewers                               | Scoped research/scanning; native delegation availability must be checked      |
| [mobile-security-reviewer](claude/mobile-security-reviewer.md) | Native Android/iOS source review when such code exists              | `mobile-code-review`                                                                    | Source review and authorized platform checks                                  |

Claude grants for these six security reviewers are Read, Grep and Glob. The code and API reviewers also
grant the read-only `mcp__serena-research__*` tools. The API reviewer also grants
`Bash(python3 .agents/tools/fga/read-only.py:*)`: [that wrapper](../tools/fga/read-only.py) runs only
`fga model validate`, `transform` and `test` on files inside the repository, with no server, store, token or
config file (tests: `bun test scripts/agent-tool-wrappers.test.ts`). The code reviewer also grants `Bash(semgrep:*)` and, through the launcher, `Bash(python3 .agents/tools/run.py semgrep-cli:*)` and
`Bash(python3 .agents/tools/run.py ast-grep:*)`, plus the `security` profile's `mcp__semgrep__*` and `mcp__ast-grep-mcp__*` tools when that
profile is active. The dependency auditor also grants `Bash(trivy fs:*)` and `Bash(python3 .agents/tools/run.py trivy:*)`. The launcher passes extra
arguments only as each CLI's `allow` policy permits (see the tools README). Unscoped Bash
and WebFetch are not granted. Codex roles disable `shell_tool` because that format has no
command allowlist. Codex cannot make the other review roles (`code-reviewer`, `architecture-reviewer`, `web-designer`)
read-only: a role file cannot set `sandbox_mode`, and turning off the shell would stop `git diff` and `bun run lint`.
Their read-only rule is an instruction in Codex and an enforced tool limit only in Claude. The security reviewers run without worktree isolation because they cannot write. `security-team-lead` may
start the five reviewers, but a subagent cannot start subagents: run it as the main session agent
(`claude --agent security-team-lead`), unverified until exercised in a fresh session.

## Skills with no role of their own

Four installed skills are not listed under any role above. Read each one when its condition matches;
the owner named is the role that normally has the matching task, and no role's definition lists them.

| Skill | Read when | Usually with |
| --- | --- | --- |
| `agentic-ai-risk-assess` | Reviewing an autonomous agent application against the OWASP agentic risks | `ai-security-assessor` |
| `ai-security-verification` | Verifying an AI system against the OWASP AI Security Verification Standard | `ai-security-assessor` |
| `securability-engineering` | Writing or refactoring code so it has the FIASSE securability qualities by default | The role changing that code |
| `prd-securability-enhancement` | Adding security requirements to a specification, user story or product brief | The coordinator, before implementation |

`multi-agentic-threat-model`, `typescript-project-setup` and `typescript-update` are routed in
[`.agents/AGENTS.md`](../AGENTS.md) and the root `AGENTS.md`. `openspec` and `pg-graph` stay deferred, as
the [agent asset guide](../README.md) records.

## Overlapping roles: defaults

Where two roles could take a task, start with the default below and add the second only when the task has
that second part. Several roles on one task is normal: name a lead and the helpers, and keep one writer per file.

| Task | Default | Add when |
| --- | --- | --- |
| Review changed code for security | `code-security-reviewer` | `api-security-reviewer` for routes, authentication or exposure; `ai-security-assessor` for agent, MCP or LLM code; `security-team-lead` only for a broad assessment that needs several reviewers consolidated |
| Dependencies | `dependency-auditor` for advisories and supply chain | `platform-engineer` when the change is an image or CI pin |
| SvelteKit route, load function, hook or session | `web-engineer` | `svelte-file-editor` for a component it needs; `api-engineer` when the API contract changes |
| Svelte or UI work | `svelte-file-editor` for the component code | `design-system-engineer` when a token, theme or shared component contract changes; `browser-qa` to verify the result in a browser |
| Permission change | `authorization-engineer` | `api-engineer` for the route that enforces it; `api-security-reviewer` for an independent review |
| Schema or query change | `data-engineer` | `api-engineer` when the response contract changes |
| Review of an API, data or authorization change | `code-reviewer` | `architecture-reviewer` as well, since those changes are written on Opus |
| Browser checks | `browser-qa` for a one-off check | `e2e-engineer` to make it a repeatable test; `web-designer` for a UX or accessibility review |
| Commit, pull request, merge | `git-engineer` for the commit and pull request | `pr-shepherd` to keep it current and enqueue it; only `pr-shepherd` merges |
| Tests | The implementer, for its own change | `test-engineer` for gaps, failure paths and flaky tests |
| `AGENTS.md` or other agent-facing text | `agent-tooling-engineer` for rules and structure | `documentation-engineer` for the human-facing wording |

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
[manifest hashes](../installed-skills.json) together. Every role has the same prompt body in both formats and
reads skills conditionally through explicit file paths; they do not preload the entire skill catalog.
`git-engineer` is limited to Read, Grep, Glob and Bash, and `pr-shepherd` to those plus the GitHub MCP tools.
`architecture-reviewer`, `code-reviewer` and `web-designer` disallow Edit, Write and NotebookEdit;
`documentation-engineer` disallows the hosted DeepWiki MCP. The upstream roles list their own tools above.
The other roles inherit the parent's tools.

Static verification covers formats, exports, source/skill paths and routing walkthroughs. It does not
prove automatic delegation, model behavior or client-enforced tool restrictions. Confirm the definitions
in a fresh client session before relying on native dispatch. Cursor's skill links remain separate;
no Cursor specialist export or runtime dispatch is claimed. Existing upstream role metadata remains as
recorded in the manifest, including the security lead's unverified delegation capability.

## Handback log

A `SubagentStop` hook (in `.agents/tools/settings.base.json`, exported to `.claude/settings.json`) runs
`bun scripts/handbacks.ts log` when a specialist finishes. It appends one line to the gitignored
`.agents/artifacts/handbacks.jsonl`: agent type, whether its last message was a `HANDBACK: <role> — <reason>`
line, and the role and reason named. It stores no task text and never stops a session. `bun scripts/handbacks.ts report`
prints runs, handbacks, the handback rate and where handbacks went, per agent. Claude Code only: Codex has no
equivalent hook here.
