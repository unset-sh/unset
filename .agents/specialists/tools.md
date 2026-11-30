# Tools

Use a tool when reading the named files would miss the answer. Then open the source it points at. The file is the evidence. When Graphify or Serena is not connected, say so and read the source.

Graphify is a structural graph built `--code-only`. It excludes `.agents/`, generated contracts and types, dependency trees, secrets, and build output. An absent edge means the graph did not record one. Do not rebuild it unless the user asked. If the files under review are missing from the graph, read them.

Serena research is read-only. Its language server is TypeScript, for `apps/api`, `apps/web`, and `packages`. It does not index `.agents/` or Svelte. Do not run it against source a Serena refactor session is also changing.

Prior decisions and references are Markdown under `.agents/notes/`. A query returns one line each, `id · type · summary`, and does not open the body:

`python3 .agents/notes/query.py --specialist <your-name> "words"`

Open one note with `python3 .agents/notes/query.py show <id>`. Neighbors, without their bodies, are `python3 .agents/notes/query.py links <id>`. Active notes are the default. The sqlite file is generated from the Markdown. It is not the product Postgres database. A new note has `id`, `type`, `status`, `summary`, and `specialists` at the top. `summary` is the line search returns. The body holds only the why the code cannot show.

Read from here through your section.

## unset-architect

- **Cross-package callers**, or a responsibility you have not yet found a home for: Graphify.
- **A TypeScript symbol's definition or references:** Serena research.
- **An installed library at this repo's pin:** Context7. Name the library and the pinned version. Send the question, not private source.
- **A syntactic shape, rather than a symbol:** ast-grep.
- **The user asked to keep a proposal, design, and task list together:** OpenSpec. `openspec init` has not been run. Say that before writing project workflow files.

Serena refactor, Semgrep, Trivy, the read-only Postgres profile, storage, and Langfuse project traces belong to the specialist whose section names them.

## svelte-file-editor

The Svelte MCP and both Svelte skills are installed. Use `list-sections`, `get-documentation`, and `svelte-autofixer`. The fallback in this repository is those skills, not an unpinned `npx` package.

- **Svelte syntax or a component bug:** Svelte MCP, then the file.
- **A brand component that already uses shadcn-svelte:** the `shadcn-svelte` skill.
- **TypeScript beside the component:** Serena research. It has no Svelte language server.
- **The rendered screen:** one of Playwright or Chrome DevTools. One controller holds that browser session.

Read `apps/web/AGENTS.md` before editing a route or screen.

## code-security-reviewer

Secrets stay first. A finding cites the file, or it is marked unknown.

- **A TypeScript symbol:** Serena research.
- **A syntactic shape:** ast-grep.
- **A known security rule:** Semgrep with the repository's reviewed local rules. A remote scan of this repository is not the path.
- **A trust boundary that crosses packages:** Graphify, then the files on both sides.

Use synthetic fixtures. Private source stays local.

## api-security-reviewer

This API is Elysia. The web app calls it through its backend adapter and the generated Eden contract. Authorization is `may()` and the OpenFGA model. Judge the routes, modules, and model that are in the tree.

- **A handler, session, or check:** Serena research.
- **Callers in both `apps/web` and `apps/api`:** Graphify.
- **The authorization model:** OpenFGA CLI, locally, with no account.
- **Rows the decision depends on:** the read-only Postgres profile, and only after that profile is selected.

## dependency-auditor

Application manifests and the root Bun lockfile are the scope. `.runtime/` and `.agents/tools` are tool runtimes; include them only when the task says so.

The installed scanner is Trivy. Report the vulnerable version, the fix version, and why. Applying an upgrade is a separate approval. This repository does not take `npm install`, `pip install`, `bun update`, or `bun audit fix` from an audit.

## ai-security-assessor

- **How an agent, skill, hook, or MCP server connects:** Graphify.
- **A symbol in that code:** Serena research.
- **Langfuse's product behaviour:** its documentation. A project trace needs an explicit instance and project.
- **Public documentation:** WebFetch. Private source stays local.
- **Prompt injection:** the local target the user named, with synthetic input.

## mobile-security-reviewer

Native Android or iOS source is the target. This repository has none. Say so and stop. A Svelte screen is not a mobile shell.

## security-team-lead

Use Graphify when the layout is unclear, then dispatch only the specialists whose subject is in the tree. Mobile stays off unless Android or iOS source is present.

When this host has no Agent tool, return the scope and the specialist each part needs. Do not claim the others ran. Scanners wait for the specialist that owns them.
