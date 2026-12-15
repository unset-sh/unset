# Agent setup instructions

Apply the [root instructions](../AGENTS.md). This folder owns shared skills, specialist definitions, tool
launchers/profiles and upstream provenance, and the agent services each tool runs on (`tools/<tool>/service/`, such
as DeepWiki and Langfuse). Product services belong in `deploy/services/`; application packages remain outside tool
runtimes.

Use `agent-tooling-engineer` for delegated first-party prompt, discovery or MCP integration work.
Use `documentation-engineer` for the wiki page plan, documentation/source selection and output-driven
input improvements; its [generation MCP](tools/deepwiki/README.md) separates preparation from paid work.
Use `ai-security-assessor` for an independent trust-boundary review. The
[specialist guide](specialists/README.md) defines ownership and handoffs.

## Skills by task

| Task                                                        | Read before changing files                                                                                                                                                                                    | Tools when needed                                                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Instructions, skill text or specialist prompts              | [writing-for-agents](skills/writing-for-agents/SKILL.md) for wording; `superpowers:writing-skills` for a skill's test-first process. Edit first-party instructions; preserve pinned upstream files unchanged. | Source/link/import checks and client discovery inspection; no MCP is required for a prose-only edit.                |
| Agent/tool architecture or data-access boundaries           | [unset-architecture-review](skills/unset-architecture-review/SKILL.md); [agent-security-audit](skills/agent-security-audit/SKILL.md) for a security assessment.                                               | Graphify/Serena research for integration boundaries; inspect canonical launcher capabilities.                       |
| MCP installation, server code, configuration or permissions | [mcp-server-review](skills/mcp-server-review/SKILL.md); add [build-mcp-server](skills/build-mcp-server/SKILL.md) for server implementation.                                                                   | Canonical `run.py --check` preflight, `export-clients.py --check`, actual MCP handshake and scoped denial tests.    |
| MCP app UI or extension packaging                           | [build-mcp-app](skills/build-mcp-app/SKILL.md) or [build-mcpb](skills/build-mcpb/SKILL.md), respectively.                                                                                                     | The reviewed SDK/build tools and one browser tool for MCP app interaction; inspect package contents.                |
| Multi-agent orchestration or RAG/model risk assessment      | [multi-agentic-threat-model](skills/multi-agentic-threat-model/SKILL.md) or [llm-risk-assess](skills/llm-risk-assess/SKILL.md) for the corresponding review.                                                  | Serena/Graphify for data flow; selected synthetic evaluation harness only after scope/budget approval.              |
| Langfuse traces, evaluation or its adapter                  | [langfuse](skills/langfuse/SKILL.md), [adapter guide](tools/langfuse/README.md) and the [service record](tools/langfuse/service/deployment.md).                                                               | `langfuse-project` observability profile for verified reads; `langfuse-docs` or installed CLI for scoped reference. |
| DeepWiki/RAG/provider data flow                             | [llm-risk-assess](skills/llm-risk-assess/SKILL.md), [service guide](tools/deepwiki/service/README.md)                                                                                                         | Private DeepWiki API/cache and local model metadata; hosted `deepwiki` MCP is for public repositories only.         |
| Dependency or credential review                             | Root dependency/security guidance; [secrets-scan](skills/secrets-scan/SKILL.md) for exposure detection.                                                                                                       | Trivy/Semgrep CE on selected tool sources; current GitHub app for upstream/advisory evidence.                       |

Jev work (`.agents/jev`) follows its [readme](jev/README.md).

## Source and discovery ownership

- `vendor/` holds unmodified upstream files with their complete required resources and licence notices.
  Record source commit, licence, hashes and reviewed compatibility in `installed-skills.json`. Changes to
  authored Unset guidance belong in `custom/`, not patched into a vendor copy.
- `skills/` and `.claude/skills/` expose the same canonical skills through discovery links. Keep links
  relative and valid after relocation. The release-managed `org-*` skills follow their separate kit process.
- `specialists/` is canonical. Native files in `.codex/agents/` and `.claude/agents/` are checked exports;
  update source, exports and manifest hashes together. A discovered specialist is not a verified dispatch.
- `artifacts/` is where an agent writes a report or survey for a person to read. The folder is
  gitignored apart from its readme. Accepted conclusions move into the owning docs or code.
- Consult [README.md](README.md) for inventory and [tools/README.md](tools/README.md) for actual readiness.
  Keep installed, configured, authenticated, exercised and deferred states distinct.

## Tool and permission boundaries

- Review exact source/version, licence, scripts/hooks, resources, runtime prerequisites and external access
  before an authorized installation. List missing prerequisites; do not blanket-install or fetch `latest`.
- Prefer Bun only where the tool supports it and the invocation has been verified. Keep Node/Python/native
  tool requirements in the isolated ignored runtime, not the application's manifests or global defaults.
- Keep `.runtime/`, `.state/`, caches, credentials and indexes out of Git. Store secret references only in
  committed configuration. Preserve credential isolation and the local read-only database/storage profiles.
- Generate MCP exports from their canonical configuration. Select the smallest profile for the task;
  installation never grants write/admin access or permission to upload private source.
- Keep Graphify structural indexing on its recorded local configuration and exclusions. Treat graph/wiki
  output as evidence to verify against source. DeepWiki-Open and the hosted DeepWiki MCP are separate tools;
  their deployment/readiness belongs in the service guide.
- DeepWiki's UI gate is not backend authorization. Preserve its SSH/no-published-port boundary and review external
  model data flow separately from local embeddings. Langfuse has dedicated data, networks and credentials;
  instrumentation is a separate privacy decision.
- Preserve private service networking and existing budget/approval boundaries. An instruction or skill edit
  does not authorize a deployment, model call, database migration or changed credential scope.

## Completion checks

Verify every changed source hash, licence/resource path, discovery link and native export. Run
`bun scripts/verify-agent-assets.ts` after changing a recorded hash, discovery link, specialist export
or MCP client export. Run the affected
launcher/adapter isolation tests for executable changes and a handshake for changed MCP configuration when
its target is authorized and available. When routing text or a skill description changes, exercise routing on
representative tasks, including a case that should not select the skill. Report discovery separately from actual client invocation.

Check formatting and organisation-kit integrity from the root. Review the diff for runtime/state/secret
files and update the inventory/readiness record only with observed results. Preserve blockers explicitly.
