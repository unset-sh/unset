# Repository agent tools

This directory owns tool configuration for `unset-sh/unset`. The configured default MCP set is **Context7, Graphify and Serena research**. The exact product checkout is trusted and native Codex loads its configuration. Open `/Users/alex/Documents/ChatGPT/unset/product` as the Codex working folder: this chat's enclosing `/Users/alex/Documents/ChatGPT/unset` is a separate Git repository and cannot inherit a child repository's MCP settings. Restarting in the parent folder is insufficient. Skill discovery works independently of MCP activation. Codex discovery now verifies 57 skills; Claude and Cursor discovery links are checked statically, and a fresh client session must confirm native indexing. Serena research also passed live TypeScript symbol and reference queries; it uses a language server, not vector embeddings. Other integrations are available on demand or blocked until their local target and access are selected. Installing a skill does not start its tools, grant access or run a scan.

The [skill coverage](coverage.md), [skill/specialist manifest](../installed-skills.json), [launcher catalog](launchers.json), [code-tool evidence](code-tools.json), [service evidence](services.json) and [npm pins](npm-pins.json) record the detailed inventory, sources, versions, licenses and verification limits. Application dependencies and deployment settings are separate.

## Team routing

These are the seven installed specialist roles plus the main coordinating agent. This table describes task routing; tools are not automatically restricted to a specialist by its name.

| Agent                      | Work                                                                                          | Tools when needed                                                                                                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main agent / architecture  | Scope work, inspect boundaries and relationships, delegate bounded tasks, consolidate results | Graphify for repository relationships; Serena research for exact symbols; Context7 for versioned upstream APIs. AWS Well-Architected skill is methodology only.                  |
| `svelte-file-editor`       | Svelte/SvelteKit components and routes                                                        | Svelte MCP, shadcn-svelte CLI, ESLint MCP; one of Playwright or Chrome DevTools for browser verification. Serena covers TypeScript; its Svelte language server is not installed. |
| `security-team-lead`       | Threat model, security review scope and findings triage                                       | Graphify and Serena research; delegate to the reviewers below. Enable scanners only for the agreed scope.                                                                        |
| `code-security-reviewer`   | Code, secrets and web security review                                                         | Serena research, ast-grep, Semgrep CE; local bounded rules and targeted source.                                                                                                  |
| `api-security-reviewer`    | API contracts, authentication and authorization                                               | Serena research, ast-grep, OpenFGA CLI for local model validation; database access only after the read-only profile is selected.                                                 |
| `dependency-auditor`       | Dependency and supply-chain review                                                            | Trivy CLI/MCP, lockfiles, optional read-only GitHub security/Dependabot tools. Include tool runtimes only when the task requests that scope.                                     |
| `ai-security-assessor`     | AI integration, agent and MCP trust boundaries                                                | Installed OWASP AI skills, Graphify, Serena research; Langfuse documentation. Project traces require explicit instance/project access.                                           |
| `mobile-security-reviewer` | Native Android/iOS source review                                                              | Installed mobile security skill and relevant source tools. Dormant for this web/API repository unless native code is introduced.                                                 |

Start with the smallest relevant source slice. Use Graphify for relationships and Serena for definitions/references; use ast-grep for syntax patterns and Semgrep for explicit security rules. Repomix is for preparing a selected context bundle, not a prerequisite for ordinary navigation. OpenSpec can keep a proposal, design, changed requirements and implementation tasks together for a substantial change. It complements Graphify's view of existing code; it does not replace code review or tests. Its CLI and router skill are installed, but `openspec init` has not been run and no workflow has been adopted.

Independent read-only investigations can run concurrently. Keep one writer per file or migration area. Do not run Serena research and refactor sessions against the same changing source concurrently. Assign one controller to a browser session. Keep scanners and graph rebuilds bounded; refresh the graph after relevant code changes, then verify findings against current source.

## Runtime status

Verification below describes what actually ran, not a claim that every integration or task has been tested.

| Tool                                                             | Status and boundary                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Context7 `4.7.3`                                                 | Default local stdio process; serves hosted documentation. Local MCP discovery verified. Queries go to the service: use library names and bounded technical questions, excluding private code, tokens and user data.                                                                                                                                                                                                             |
| Graphify `0.9.113`                                               | Default local MCP and code-only graph ready. `graph_stats` returned **6,140 nodes, 12,754 edges, 369 communities**. All 1,296 manifest files passed exclusion checks, including nine SQL migrations. Provider fallback and query logging are off. GitHub PR tools are excluded.                                                                                                                                                 |
| Serena `2.1.0`                                                   | Default research profile: ten fixed read-only/navigation tools. Product activation and a TypeScript symbol overview passed with local TypeScript `6.0.3` / language server `6.1.0`. Separate 16-tool refactor profile is optional; real edits and cross-package reference accuracy are untested. Usage reporting is explicitly disabled.                                                                                        |
| ast-grep CLI `0.51.3` + maintainer MCP                           | Installed; CLI and four MCP tool declarations verified. Optional structural searches; no scan or rewrite run during setup.                                                                                                                                                                                                                                                                                                      |
| Semgrep CE `1.186.0` + official MCP                              | Installed; four local tool declarations verified. Explicit reviewed rules required; metrics, tracing and remote scanning tools disabled. MCP startup still fetches public OAuth metadata from `semgrep.dev`, so it is not completely offline.                                                                                                                                                                                   |
| Trivy `0.76.2` + Aqua MCP `0.0.20`                               | Installed; version/discovery verified. Experimental MCP; filesystem tools selected, remote repository/image tools excluded. Vulnerability database downloads may need network; no security scan ran during setup.                                                                                                                                                                                                               |
| Svelte MCP `0.1.31`, shadcn-svelte `1.8.1`                       | Installed, optional frontend tools. Keep generation or code-changing operations task-scoped. Application packages were not upgraded.                                                                                                                                                                                                                                                                                            |
| ESLint MCP `0.3.17`                                              | Official package installed, optional in the web profile. Use the repository lint configuration; source linting is separate from installation verification.                                                                                                                                                                                                                                                                      |
| Playwright MCP `0.0.86` / CLI `0.1.25`; Chrome DevTools `1.13.0` | Installed, optional. MCP browser launches use an isolated headless Chromium profile. Chrome usage statistics and CrUX access are disabled. Both MCPs passed isolated synthetic localhost page checks. Browser binaries here are macOS arm64 artifacts; upstream Playwright packages couple to driver `1.66.0-alpha-2026-11-18`, isolated from application dependencies.                                                         |
| Repomix `1.19.0`                                                 | Installed, optional. MCP uses repository sandbox mode. Select files and inspect the result before sharing; packing does not authorize an upload.                                                                                                                                                                                                                                                                                |
| OpenSpec `2.1.1`                                                 | CLI installed, workflow optional. No project initialization or instruction rewrite performed. Telemetry disabled.                                                                                                                                                                                                                                                                                                               |
| OpenFGA CLI `0.9.0`                                              | Installed; help/version verified. Local model validation needs no account. Port 8080 accepts TCP, but service identity, store and model are unverified. No live authorization operation ran.                                                                                                                                                                                                                                    |
| Official GitHub MCP `2.2.0`                                      | Installed and inactive. Alex selected the existing authenticated GitHub app connection. No additional token or OAuth grant is needed. See [authentication options](github/README.md).                                                                                                                                                                                                                                           |
| Drizzle ORM/Kit `1.0.0-rc.6`                                     | The approved coordinated application upgrade passed the full Linux API check (865 tests), focused migration/authentication tests and API image validation. The optional MCP starts from `apps/api`; native discovery exposes only `check`/`export`. Bun and dotenv autoload are disabled and no database credentials are forwarded. File-writing/database tools are client-denied. See [Drizzle validation](drizzle/README.md). |
| Project Bun `1.4.5`                                              | Official verified binary installed under `.runtime/bun/` to match `.bun-version`; the user's global Bun was not replaced. Use `.runtime/bun/bin` on PATH for application checks that spawn Bun.                                                                                                                                                                                                                                 |
| Microsoft PostgreSQL MCP `0.3.1`                                 | Local `unset-local-ro` profile is ready using an isolated container and dedicated `unset_agent_ro` database role. Only six connection/context/query tools are exposed. Connection, identity, read-only transactions and rejected writes passed. The current test database has no application tables; future grants require review. See [PostgreSQL setup](postgres/README.md).                                                  |
| RustFS MCP                                                       | Local fixture is running on loopback port 9000 with a dedicated service account restricted to reading bucket `check`. MCP discovery and bucket listing passed; uploads and administration were denied. Keys are in ignored owner-private state, loaded only for this tool. IAM state is temporary and must be reprovisioned after fixture recreation.                                                                           |
| DeepWiki                                                         | Optional official hosted public-repository MCP; metadata handshake passed. No official self-host distribution verified. Do not send private repository material.                                                                                                                                                                                                                                                                |
| Langfuse                                                         | v4.83.0 is healthy on isolated homelab VM641. Owner login, synthetic trace ingestion/query and media upload/download passed. The optional `langfuse-project` MCP exposes eleven verified read tools; project credentials persist only on the VM. See [project MCP](langfuse/README.md) and [deployment](../../deploy/services/langfuse/deployment.md).                                                                          |
| Better Auth docs / OpenFGA docs / Vercel                         | Optional remote integrations. OpenFGA OAuth completed in Codex and native discovery passed; only documentation search is enabled, feedback is denied. Claude needs its own sign-in. Vercel remains inactive and is unnecessary for the current homelab deployment.                                                                                                                                                              |
| AWS API MCP `1.6.1`                                              | Installed but inactive and absent from launchers. Unset is not using AWS; retain architecture guidance only. No cloud operational connection is wanted.                                                                                                                                                                                                                                                                         |

## Running and maintaining the setup

Use the repository root as the working directory:

```sh
python3 .agents/tools/run.py --check graphify
python3 .agents/tools/run.py --check serena-research
python3 .agents/tools/run.py ast-grep --version
python3 .agents/tools/export-clients.py --check
```

Standalone developer-tool tests run explicitly with their pinned runtimes; they are excluded from the
application's root `bun test` because `.runtime/` is intentionally absent from fresh application/CI installs.
For the authored Langfuse adapter, run `node --test .agents/tools/langfuse/project-mcp.test.mjs` after installing
its recorded SDK runtime. ESLint still checks authored JavaScript tools. The adapter's three tests and actual
read-only MCP probe passed during setup.

`--check` validates executable presence and required environment names; it does not connect, start a model, prove authentication or test tool behavior. Runtime state lives in ignored `.state/`; binaries and dependencies live in ignored `.runtime/`. The launcher does not load `.env` files or a login shell, and forwards only its explicit environment allowlist. Do not put keys in the catalog, command arguments or tracked files.

[launchers.json](launchers.json) is the canonical configuration catalog. Regenerate native exports with `python3 .agents/tools/export-clients.py`, then run its `--check` mode. Codex receives all server entries with optional entries disabled. Claude's root `.mcp.json` contains only the three defaults; optional files live under `.agents/tools/profiles/`. For example, start Claude from this repository with `claude --mcp-config .agents/tools/profiles/web.mcp.json` to add the web tools; normal client approval remains in effect. Refactoring requires replacing the research mode, not adding a second Serena session: start with `claude --strict-mcp-config --mcp-config .agents/tools/profiles/refactor.mcp.json`. That profile retains Context7 and Graphify alongside Serena refactor and ast-grep. Generation owns the MCP exports and tool-denial settings; the client must run from the trusted product checkout and reload configuration. Only the exact product path was added to Codex's trusted projects; approval and sandbox policies were preserved. PostgreSQL and RustFS are configured in their optional profiles with the access restrictions described below.

Serena's four canonical YAML files use its `$projectDir` placeholder. The launcher materializes them under separate research/refactor state homes and links the pinned local language-server runtime. Graphify's [index recipe](graphify/index.json) contains the exact command, environment and exclusions with `@ROOT@` placeholders. Preserve `GRAPHIFY_BACKEND=none`: the CLI does not accept `--backend none`. Agent assets, dependency trees, generated contracts/types, secrets and build outputs are excluded. The graph is structural, not an exhaustive semantic model; verify conclusions against source.

For reinstalling or moving to another platform, use each exact source pin and installer recorded in the manifests. Python `requirements.lock` files snapshot the installed macOS arm64 environments, not a cross-platform resolver lock. Python 3.12 is used for Serena, Graphify and Semgrep; ast-grep MCP uses Python 3.14. The installed Node runtime satisfies the strongest current prerequisite (TypeScript language server requires Node >=22.22.2). Browser/native binary paths must be regenerated for another OS/architecture. Never replace these with an unreviewed latest-version installer or modify application dependencies to satisfy tool runtimes.

Community alternatives remain proposals: establish the exact maintainer/repository/license, pin and review the source, choose a local target and minimal permissions, then test discovery before activation. No community operational OpenFGA MCP was installed. DeepWiki-Open was separately approved and deployed; it is distinct from the official hosted DeepWiki MCP. Community skills already recorded in the skill manifest remain distinct from official upstream tools; their presence does not authorize additional services.

Canonical specialist definitions remain under `.agents/specialists/`; real native files under `.codex/agents/` and `.claude/agents/` are compatibility exports. Keep their bytes and manifest hashes synchronized. Skills use discovery links to their central source trees. Discovery verifies installation, not that a client has dispatched every specialist or obeyed every suggested routing choice.

## Local services and private homelab deployment

Repository instructions, skills and specialist definitions remain under root `.agents/`.
The authorized Langfuse and DeepWiki-Open homelab services follow the existing
`deploy/services/<service>/` ownership; this does not move the agent setup out of the root.
Keep its database, storage, networks, credentials and lifecycle separate from the product.
The local disposable RustFS fixture and isolated PostgreSQL MCP runtime are now running or available.
Langfuse and DeepWiki-Open are now deployed privately. No product service or data volume was replaced.

Langfuse runs on new VM641 (`10.10.0.248`) on pve-02. The [deployment record](../../deploy/services/langfuse/deployment.md)
contains verified health, owner sign-in, synthetic ingestion/media results, source/image pins and private credential locations.
The current browser tunnel is <http://127.0.0.1:13000>. The service publishes no VM ports and has no public/Pangolin route.
The optional `observability` profile uses the [read-only MCP adapter](langfuse/README.md), which opens its own private
SSH socket; it does not depend on the browser tunnel. VM autostart, backups/restore drills and OS maintenance remain followups.

The official DeepWiki MCP remains a separate hosted public-repository service. The approved community
[DeepWiki-Open deployment](../../deploy/services/deepwiki/README.md) runs on llm-01/CT631 (`10.10.0.81`)
with local Ollama, `qwen3:1.7b` generation and `nomic-embed-text:v1.5` embeddings. GPU inference, embeddings and
public fixture indexing passed in short tests. The historical public self-wiki produced six pages, five
substantive and one missing source context, using eight requests. The separately approved private wiki
now has **12 cached pages** from an immutable 552-file snapshot of commit `f561ef3c740d24a423339a6d240d391ede24584f`.
Its 13 requests used 202,453 input/20,582 output tokens and reserved US$4.259840 within a US$10 allowance;
reservation is not verified billing. It supplied each page's designated source files directly, without
building an embedding index or executing source. External generation is disabled again; both ledgers
and the cache were preserved, and Ollama is unchanged. **Local Ask/search for the private snapshot is
unprepared and untested**; the cached authoring provider remains selected initially and cloud Ask is denied.
The service guide records the current five-file overlay and nonsecret private settings file. Its browser
tunnel is <http://127.0.0.1:13010>; no host container ports
are published. No native MCP exists in the reviewed DeepWiki-Open source, and DeepWiki-to-Langfuse tracing has
not been integrated. Model output quality requires a representative review, not just a successful health check.

The old Hermes workload/model in CT631 and Hermes runtime on the shared Paperclip VM622 were removed.
Paperclip and shared Node runtime were preserved; VM622 was returned to its original stopped state. LLM-02
remains stopped and is not needed by this deployment. The standard Hermes installation and proxy routes are now retired in both reviewed Ansible checkouts,
with hash-guarded edits preserving concurrent work. Dormant Paperclip registrations/history were not inspected
or deleted; bundled adapter names and historical/direct role files are not evidence of a running Hermes service.

The PostgreSQL profile uses the existing disposable local test database, owned by another checkout
of the same `unset-sh/unset` repository. The launcher verifies its exact container identity before
connecting. Its ephemeral MCP container has one environment profile, no host profile/keychain mounts
and no file-writing capability in the exposed tool set. Microsoft's environment profile does not
support `access_mode: ro`; the read-only boundary is the dedicated database role, the query tool
and client tool restrictions. Mutation and profile-editing tools remain excluded.

RustFS is prepared for `http://127.0.0.1:9000` only. Its launcher loads the newly provisioned
`UNSET_RUSTFS_ACCESS_KEY_ID` / `UNSET_RUSTFS_SECRET_ACCESS_KEY` from the ignored mode-0600
`.state/rustfs/mcp-credentials.json` and disables shared AWS credential/config discovery. Only the
dedicated disposable `unset-agent-rustfs` fixture was started. See its [policy](rustfs/read-only-policy.json)
and [provisioner](rustfs/provision.py). The current account allows list/read on `check`; no global bucket
permission was needed. Upstream credential-fragment logging is suppressed with `RUST_LOG=warn`. Later homelab endpoints and
permissions require an explicit configuration change.
