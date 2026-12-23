# Repository agents

Project-scoped installation for `unset-sh/unset`, reviewed on 2026-11-27.
There are 53 official upstream skills, three explicitly requested GitHub-hosted
community skills, one custom Unset architecture skill, and 24 specialist definitions each for Codex and Claude (seventeen original engineering roles and seven upstream roles).

This is the central home for repository skills, specialist definitions, tool
setup and upstream sources. Start with [tool setup](tools/README.md) to see
which runtimes are ready, or use the skill inventory below.

## Folder layout

| Path                            | Contents                                                         |
| ------------------------------- | ---------------------------------------------------------------- |
| `skills/`                       | Named skill entries pointing to the pinned source                |
| `specialists/claude/`           | Canonical Claude specialist definitions                          |
| `specialists/codex/`            | Canonical Codex specialist definitions                           |
| `tools/`                        | Tool runtimes, configuration, launchers and profiles             |
| `vendor/`                       | Unmodified upstream sources, resources and licence notices       |
| `custom/`                       | Original Unset skills maintained in this repository              |
| `artifacts/`                    | Agent-written reports and surveys; gitignored except this readme |
| `plays/`, `templates/`, `data/` | OWASP resource aliases                                           |
| `installed-skills.json`         | Source pins, checksums, discovery links and native exports       |

Skills contain knowledge and specialist prompts; their tool runtimes and MCP profiles
are maintained separately under `tools/`. The selected runtimes are installed and
verified as described there. Account connections, hooks, Dependabot/workflow changes
and security scans are separate actions. The custom
[architecture review skill](custom/unset-architecture-review/SKILL.md) applies the recorded
review decisions and service-neutral AWS Well-Architected methods to Unset. It requires
no AWS account or operational MCP. Folder-specific task routing lives in each first-party `AGENTS.md`; matching `CLAUDE.md` files import that shared guidance.

## Inventory

| Source                             | Discoverable skills                                                                                                                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Elysia                             | `elysiajs` (official v2 guidance; skill license unverified)                                                                                                                                                                                                        |
| Svelte                             | `svelte-code-writer`, `svelte-core-bestpractices`                                                                                                                                                                                                                  |
| Docker                             | `docker-project-foundations`, `docker-build-strategies`, `docker-compose-patterns`, `docker-destructive-guardrails`                                                                                                                                                |
| Valkey                             | `valkey`                                                                                                                                                                                                                                                           |
| OpenFGA                            | `openfga`                                                                                                                                                                                                                                                          |
| Scalar                             | `scalar-api-reference`                                                                                                                                                                                                                                             |
| GitHub CLI                         | `gh-skill`                                                                                                                                                                                                                                                         |
| Microsoft Playwright CLI           | `playwright-cli`                                                                                                                                                                                                                                                   |
| OWASP code security                | `code-review-security`, `api-security-review`, `web-security-review`, `secrets-scan`, `sca-audit`, `iac-security-review`, `mobile-code-review`, `securability-engineering`, `securability-engineering-review`, `prd-securability-enhancement`, `security-guidance` |
| OWASP AI security                  | `multi-agentic-threat-model`, `agent-security-audit`, `llm-risk-assess`, `agentic-ai-risk-assess`, `mcp-server-review`, `prompt-injection-test`, `ai-security-verification`                                                                                        |
| Microsoft TypeScript               | `typescript-project-setup`, `typescript-publish-types`, `typescript-build-references`, `typescript-strict`, `typescript-update`                                                                                                                                    |
| Drizzle                            | `drizzle` (version caveats below)                                                                                                                                                                                                                                  |
| AWS architecture methodology       | `aws-well-architected-review`                                                                                                                                                                                                                                      |
| Langfuse                           | `langfuse`                                                                                                                                                                                                                                                         |
| OpenSpec                           | `openspec` (available; workflow not initialized)                                                                                                                                                                                                                   |
| TanStack Svelte Table 9            | `getting-started`, `table-state`, `with-tanstack-virtual` (brand table/virtual-scrolling tasks only)                                                                                                                                                               |
| Official MCP development           | `build-mcp-server`, `build-mcp-app`, `build-mcpb`                                                                                                                                                                                                                  |
| Official UI SDK                    | `ui-sdk`                                                                                                                                                                                                                                                           |
| GitHub-hosted community collection | `github-actions-hardening`, `dependabot`                                                                                                                                                                                                                           |
| Matt Pocock writing guidance       | `writing-for-agents` (explicitly requested community skill)                                                                                                                                                                                                        |

The official `shadcn-svelte` skill is installed unchanged and is the selected
guidance for the brand rework. AT Protocol provides `lex-setup`, `lex-schema`,
`lex-data` and `lex-client`, also installed unchanged. Scoped instructions in
`packages/brand/`, `apps/web/` and `packages/lexicons/` connect this guidance to
the current implementation. The brand rework and any client migration have not
been implemented by installing the skills.

Microsoft PostgreSQL also supplies `postgresql-best-practices` and `pg-graph`,
installed with a local read-only PostgreSQL profile. Apache AGE remains uninstalled.

The [specialist routing guide](specialists/README.md) maps all 23 roles to their triggers, skills,
owning scopes and tools. Ten original roles cover architecture, API, authorization, data, git, AT Protocol,
design systems, platform work, browser QA and agent tooling. The seven upstream Svelte/security roles
are preserved. Mobile and AI-product reviews apply when those components exist; installing a role
does not establish an application feature.

## When to read a skill whose description has no trigger

Vendor skill files stay unmodified, so these triggers live here instead of in the skill's own description.
Every installed skill can be invoked by an agent: none sets `disable-model-invocation: true`, and
`shadcn-svelte` sets only `user-invocable: false`, which stops a person typing it but not an agent loading it.

| Skill                        | Read when                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `playwright-cli`             | Driving a browser, reproducing a page flow or writing a Playwright test                                                                          |
| `multi-agentic-threat-model` | Threat modeling a system of several cooperating agents                                                                                           |
| `security-guidance`          | Writing or changing authentication, authorization, untrusted input or sensitive-data handling                                                    |
| `postgresql-best-practices`  | Writing PostgreSQL SQL that Drizzle does not express: indexes, JSONB, partitioning, row-level security, full-text search, pooling or replication |
| `drizzle`                    | Changing a Drizzle schema or query, or generating or applying a drizzle-kit migration                                                            |
| `shadcn-svelte`              | Adding, updating, fixing or styling a shadcn-svelte component                                                                                    |
| `getting-started`            | Creating a TanStack Table v9 table in Svelte (the name is TanStack's, not ours)                                                                  |
| `table-state`                | Controlling or deriving state of a TanStack Table in Svelte                                                                                      |
| `with-tanstack-virtual`      | Virtualizing the rows or columns of a TanStack Table in Svelte                                                                                   |
| `typescript-project-setup`   | Starting a new TypeScript workspace or package                                                                                                   |
| `pg-graph`                   | Apache AGE graph queries; deferred until a PostgreSQL database is selected                                                                       |

## Source, discovery and compatibility

[installed-skills.json](installed-skills.json) records source repositories,
immutable Git commits or exact package versions, licences, SHA-256 hashes, discovery links, runtime prerequisites,
deferrals and specialist adapters. The `vendor/` tree preserves upstream bytes
and accompanying license notices. These third-party materials retain their own
licences; see each source's licence and OWASP's `THIRD_PARTY_NOTICES.md`.
TanStack sources are the existing installed 9.0.0 package files,
with package metadata, MIT notices and lockfile integrity recorded; no independent
Git revision or fresh registry integrity check is claimed.

Paths in this paragraph are relative to the repository root. Codex discovers
the canonical entries under `.agents/skills/`. Claude's `.claude/skills/` and
Cursor's native `.cursor/skills/` each contain 63 relative links to those same
entries; every entry resolves to its pinned vendor or custom source folder.
[Cursor documents both project roots](https://cursor.com/docs/skills), as well
as Claude/Codex compatibility paths. No skill body was copied or changed to add
Cursor's native path. The former `agents/` directory has been removed.

Specialists are maintained in `.agents/specialists/`. Native files under
`.codex/agents/*.toml` and `.claude/agents/*.md` are byte-identical exports,
not independently maintained definitions. Codex rejects symlinked role files,
so these exports stay real files. See the
[Codex role-loader test](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/core/src/agent/role_tests.rs).
Update the central definition and its native export together; the installation
manifest records hashes for comparison. Release-managed organisation files keep their existing
locations under `.claude/`.

Codex discovery verified 57 of the 63 skills with zero repository errors; `typesafe-ai`, added afterwards, has not been through a Codex discovery run. It exposes
OWASP names as `code-security-skills:<name>` or `ai-security-skills:<name>`,
Valkey as `valkey:valkey`, and MCP authoring as `mcp-server-dev:<name>`; exact discovered names are in the manifest.
Claude paths and native specialist formats were checked statically; live
Claude discovery and specialist dispatch have not been exercised. Cursor's
63 native links, canonical targets and `SKILL.md` files were verified statically;
a fresh Cursor session has not been checked. An earlier 55-skill session list
does not verify this 63-skill catalogue. Verify discovery and duplicate-name
handling after starting a fresh Cursor session; the files alone do not prove
runtime selection. No Cursor specialist exports were installed.

`scripts/verify-agent-assets.ts` rechecks every recorded source hash, byte length,
Git blob identity, discovery link and specialist export hash during the root CI
command. It also runs `python3 .agents/tools/export-clients.py --check`. Three
OWASP `references` symlinks are recorded in `files[]` and documented under
[OWASP resource paths](#owasp-resource-paths); they are not discovery links, so
they are absent from `links[]`. The verifier names those three paths and still
checks their targets and hashes. Existing source pins, upstream bodies, licences
and managed organisation copies are unchanged; the Elysia source is added at its recorded pin.

The seven upstream specialist adapters keep upstream prompt bodies and add a fit check and repository context.
`svelte-file-editor` replaces the unpinned `npx` fallback with launcher id `svelte` and allow-lists Read, Grep,
Glob, Edit, Write and the `svelte` MCP tools, with no Bash. Claude's comma-separated
skill metadata is converted to a YAML list. Codex receives native metadata and
explicit paths to required skills. Both receive resource locations. Codex
inherits its parent model and MCP connections. The six security reviewers disable
Codex `shell_tool`. Claude retains upstream model and worktree metadata, and those
reviewers grant Read, Grep and Glob. The code reviewer also grants `Bash(semgrep:*)` and
`Bash(python3 .agents/tools/run.py:*)`. The dependency auditor also grants `Bash(trivy fs:*)` and
`Bash(python3 .agents/tools/run.py:*)`. Unscoped Bash and WebFetch are not granted. A declared tool
is not task authorization.
The portable Svelte definition is used without `permissionMode: acceptEdits`.
The ten original roles inherit the parent model/tools/permissions and read selected skills through
explicit paths; their prompts specify task preferences rather than enforced tool restrictions. Their
canonical Claude/Codex prompt bodies match, and native exports remain byte-identical real files.

OWASP's `security-team-lead` describes orchestration, but its upstream tool list
does not include `Agent`. Experimental teams have not been enabled or tested.
Treat specialist dispatch and runtime validation as unverified until exercised
in the client. Installation alone does not prove either.

## Prerequisites and deferred skills

- `svelte-code-writer` and the Svelte specialist need the official Svelte CLI/MCP
  for their required analysis. That runtime is installed in the optional web profile.
- `openfga`, the `fga` CLI and its wrapper (`tools/fga/`) are still installed and have no work here: Postgres decides
  permissions ([who may do what](../apps/api/docs/domains.md#who-may-do-what)).
- `playwright-cli` has its CLI and browser runtime installed; optional PR attachment
  examples also require a newer `gh` than the locally audited 2.92.0.
- Docker execution needs Docker/Compose. The separately authorized local fixtures and homelab deployments are recorded
  in the tool and deployment guides. Other operational examples remain subject to task scope.
- PostgreSQL's two skills need a selected PostgreSQL MCP/database; `pg-graph`
  additionally needs Apache AGE. The local read-only database profile is verified; AGE setup remains pending.
- `shadcn-svelte` needs its CLI for registry and component commands. Its upstream
  files and tool declarations are preserved; the pinned CLI is installed under `tools/`.
- AT Protocol skills include upstream monorepo paths and sibling references.
  Follow `packages/lexicons/AGENTS.md` for current Bun commands, generated output
  and package boundaries.
- Microsoft TypeScript guidance preserves the existing TypeScript 6 compiler API
  and TypeScript 7 checker split. Setup, upgrades and project-reference migrations
  require a matching task; the skill installation does not change compiler versions.
- Drizzle's official skill remains pinned unchanged. Alex subsequently approved ORM/Kit
  `1.0.0-rc.6` and Better Auth's official v1 adapter. The coordinated application upgrade,
  history conversion and disposable-database validation are in progress; see
  [compatibility and validation](tools/drizzle/README.md). The optional MCP exposes
  `check`/`export` through client permissions. Keep the custom migration runner and
  prohibit `drizzle-kit push` or `drizzle-kit migrate`.
- AWS guidance is for architecture review methodology. Unset does not use AWS;
  no AWS account, operational skill or guardrail deployment is required or enabled.
- Langfuse now has an explicitly authorized isolated homelab instance and project.
  Its optional read-only MCP adapter uses VM-only project credentials over SSH.
  See [Langfuse setup](tools/langfuse/README.md). Application SDK instrumentation
  remains separate; the docs MCP is not access to project traces.
- OpenSpec guidance is available, but no `openspec init` or workflow conversion
  was performed. Its router includes fallback references for sibling workflows
  that are not separately installed. Upstream tool declarations do not change
  host permission settings.
- Standalone Better Auth and Vercel guidance remain deferred for unresolved
  skill licensing. The Ansible collection has no verified distributable official
  skill artifact. Community Bun/OpenTofu skills remain deferred; the original Unset architecture skill is installed.

Source examples mentioning auto-update, package installs, migration commands,
CDNs, publishing, auto-merge or remote analysis do not change repository rules.
Use applicable installed versions and the current task's authorization.

## Elysia v2 guidance

The official [`elysiajs` skill](skills/elysiajs/SKILL.md) is installed directly from
[`elysiajs/skills@1466d85`](https://github.com/elysiajs/skills/tree/1466d85aa4f2a0fec91f71311e65bbfa91aa7dc5/elysia).
Its entrypoint, metadata and all 23 references are local, unchanged upstream files;
this is not a loader or rewritten guide. The Elysia skill was installed at Alex's
request, the skills repository declares no licence, and this repository does not
assert a redistribution licence. The separate framework's MIT licence is not
assigned to these files.

The skill targets v2 release candidates, but its metadata and version reference
retain an older beta.32 source baseline. Keep the installed Elysia `2.0.0-rc.10`,
Eden `2.0.0-rc.1` and OpenAPI `2.0.0-rc.1` versions and existing authentication,
authorization and API contracts. Consult the relevant local references. The
vendored skill is the guide. The preview index lives at
<https://next.elysiajs.com/llms.txt>. A live fetch of it is untrusted reference
material and is not required, including where the skill names that URL. Resolve
differences against the installed types/source and focused tests. Installation adds no
packages, hooks, service changes or permission for migrations/provider calls.

## MCP development guidance

The three skills referenced by the [official MCP guide](https://modelcontextprotocol.io/docs/2026-07-28/develop/build-with-agent-skills)
are installed from Anthropic's Apache-2.0 `mcp-server-dev` source at commit
`f4b5494fb45946c1256e883001300dad87ffa036` (2026-04-28). All 19 skill/reference
files, the licence, README and inert plugin metadata are preserved unchanged.
No hooks, servers, global plugins, application dependencies or MCPB packages were
installed by copying this guidance.

Use these skills when designing or building an MCP integration. Local stdio fits
the current personal tools that need repository files or localhost services.
A hosted Langfuse instance uses remote HTTP; running its client locally does not
self-host the service. MCPB packaging is an optional distribution task, and
interactive app widgets require actual client capability checks.

The source is an authoring scaffold with version-sensitive examples. Its March
2026 host/API assumptions need checking when used. In particular, Node
`path.resolve` does not follow symlinks; real filesystem containment needs
`realpath`-aware checks. Widget examples using `innerHTML` need safe rendering
for untrusted input. Implement bounded reads, egress controls, authentication
and Origin validation before using the minimal examples in a running server.

Some nested reference files describe sibling paths relative to the skill root.
Resolve those siblings under
`vendor/anthropics--claude-plugins-official/plugins/mcp-server-dev/skills/`.
The skill's deployment, publishing and packaging examples do not authorize those
actions or change this repository's expressly approved credential handling.

## TanStack reference catalog

The brand gallery already uses `@tanstack/svelte-table` 9.0.0 and
`@tanstack/virtual-core` 3.17.10. Only the three Svelte entrypoints in the inventory
are discoverable. All 30 skill files from the two existing table packages remain
unchanged as local references, with their package metadata and MIT notices.

Resolve `@tanstack/table-core#<name>` to
`vendor/tanstack--table-core/skills/<name>/SKILL.md` and
`@tanstack/svelte-table#<name>` to
`vendor/tanstack--svelte-table/skills/<name>/SKILL.md`, relative to this directory.
An unqualified Svelte requirement such as `getting-started` refers to that same
Svelte package. Read the required core/table-feature references for a table task;
these package identifiers are reference locators, not native client skill names.

| Package                        | Reference catalog                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tanstack/table-core` 9.0.0   | `aggregation`, `api-not-found`, `cell-selection`, `cell-spanning`, `client-vs-server`, `column-faceting`, `column-filtering`, `column-ordering`, `column-pinning`, `column-resizing`, `column-sizing`, `column-visibility`, `core`, `custom-features`, `expanding`, `global-filtering`, `grouping`, `migrate-v8-to-v9`, `pagination`, `row-pinning`, `row-selection`, `sorting`, `table-features`, `typescript` |
| `@tanstack/svelte-table` 9.0.0 | `create-table-hook`, `getting-started`, `migrate-v8-to-v9`, `table-state`, `with-tanstack-query`, `with-tanstack-virtual`                                                                                                                                                                                                                                                                                       |

Both packages name a reference `migrate-v8-to-v9`; neither has a native discovery
entry. The current package is already v9. Optional integration examples do not
authorize adding TanStack Query or any other dependency.

## OWASP resource paths

Keep `vendor/owasp` in its original structure. The original `references` symlinks
point to shared AI/OpenCRE datasets and must not be retargeted to the code datasets.

For bare `plays/`, `templates/`, and `data/` references, use the matching paths
under `.agents/` (or the `.agents/` and `.claude/` discovery aliases), or the canonical upstream plugin
root. The resource aliases also support lexically normalized `../../plays`
links from the Codex and Claude discovery paths. Data aliases cover all eight
dataset directories. Cursor's new aliases expose skills only: resolve the
canonical vendor/plugin directory before following these parent-relative
resource paths. Cursor's runtime resource resolution has not been exercised.
Do not resolve a reference outside this repository.

Six links are broken in the pinned upstream
`vendor/owasp/plugins/code-security-skills/plays/securability-engineering-review.md`.
The source remains unchanged. Use these canonical paths relative to `vendor/owasp/`:

| Upstream lines | Correct resource                                                               |
| -------------- | ------------------------------------------------------------------------------ |
| 5, 129         | `plugins/code-security-skills/skills/securability-engineering-review/SKILL.md` |
| 112, 130       | `plugins/code-security-skills/templates/finding.md`                            |
| 115, 131       | `plugins/code-security-skills/templates/report.md`                             |

The full-loop generation play is an upstream TODO; some PRD guidance contains
older ASVS chapter mappings. Verify requirements against the bundled/current
standard before reporting compliance. Placeholder paths such as `CWE-XXX.md`
must be replaced with an actual relevant identifier.

## Updates

Update a named source deliberately: review its new commit, license, prompts,
scripts, access requirements and resources; refresh the pristine files and
manifest together; then recheck discovery and adapters. Do not run blanket
skill updates against these pinned copies. Formatting and linting exclude
vendored content and resource links so routine app checks preserve source bytes.
Vendored skill fixtures and their aliases are excluded from application test
discovery in `bunfig.toml`. Root CI rechecks the recorded hashes and links. It
does not update skills on its own.

## UI SDK guidance

The official [UI SDK skill](https://ui-sdk.dev/docs/agents/skills) is installed unchanged
from `vercel-labs/ui@855bc7fd4df3d61aee33d9d975dc3e4f71debc6c`, including all seven references
and its Apache-2.0 licence. Alex accepts the beta for the brand work. This installs guidance;
no UI SDK application packages or component migration were added. Follow the Svelte adapter
for an authorized implementation and read docs matching the installed package version.

Its agent bridge can expose component state/actions, and WebMCP can register them with a
supporting browser. Neither is a standalone MCP server for this repository's tool catalog.
Keep application authorization, confirmation and sensitive-value boundaries intact. Upstream
automatic dependency/CDN installation and expected-failure testing suggestions do not override
repository rules or authorize concealing regressions.
