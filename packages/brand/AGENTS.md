# Brand package

Apply the [root instructions](../../AGENTS.md). This package owns the editable visual contract, generated
styles/assets, fixed default link card, brand guidelines, Hugo guide and private Svelte gallery.

Use `design-system-engineer` for delegated shared visual/component-contract work, the existing
`svelte-file-editor` for assigned Svelte implementation, and `browser-qa` for interaction verification.
Keep one file owner through the [specialist guide](../../.agents/specialists/README.md).

## Task routing

Tool names and profiles refer to [the installed catalog](../../.agents/tools/README.md) and [profile files](../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                               | Read                                                                                                                                                         | Tools when needed                                                                                             |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Composing/styling shadcn components or changing registry workflows | [shadcn-svelte](../../.agents/skills/shadcn-svelte/SKILL.md)                                                                                                 | Pinned `shadcn-svelte` CLI and Svelte analyser; inspect provenance changes.                                   |
| Editing/analyzing Svelte components or Svelte modules              | [svelte-code-writer](../../.agents/skills/svelte-code-writer/SKILL.md), [svelte-core-bestpractices](../../.agents/skills/svelte-core-bestpractices/SKILL.md) | `svelte` MCP in the web profile; `svelte-file-editor` specialist when available.                              |
| Evaluating or implementing the approved UI SDK integration         | [ui-sdk](../../.agents/skills/ui-sdk/SKILL.md), including its Svelte references                                                                              | Svelte analyser plus Playwright or Chrome DevTools for the approved interaction; no UI SDK MCP is configured. |
| Creating a TanStack Table v9 table                                 | [getting-started](../../.agents/skills/getting-started/SKILL.md)                                                                                             | Svelte analyser and gallery interaction checks. Context7 only after the installed Table skill leaves a version question unanswered.                     |
| Changing controlled table state/reactivity                         | [table-state](../../.agents/skills/table-state/SKILL.md)                                                                                                     | Svelte analyser and relevant gallery tests; browser tool for state transitions.                               |
| Virtualizing table rows or columns                                 | [with-tanstack-virtual](../../.agents/skills/with-tanstack-virtual/SKILL.md)                                                                                 | Playwright/Chrome DevTools for scroll, focus and layout; Svelte analyser.                                     |

Use package-qualified TanStack references from the [skill catalog](../../.agents/README.md) for other
table features. These routes do not select additional libraries.

## Contract and UI boundaries

- `src/contract.json` is editable source; generate `dist/` and consume it in the guide/gallery. Preserve status and provenance instead of duplicating palettes. [Decision 0001](docs/decisions/0001-contract-and-guide.md) supersedes the sheet-copy-only workflow.
- Alex selected official shadcn-svelte workflows for the brand rework and approved UI SDK beta. Those migrations are not implemented. Evolve the existing pinned-gallery pipeline, provenance, checks and documentation together; its current form is not a permanent restriction.
- Business rules, auth, data fetching and app state belong to consumers. Interaction behavior stays in shadcn-svelte/Bits UI or the consumer; brand adapters style documented markup/states. Data-driven images belong to `packages/rendering`; shared automation belongs to `unset-sh/tooling`.
- Public imports use package exports. The archive excludes website/tooling files and has no runtime dependencies or install hooks.
- Pin fonts/icons; retain local assets without runtime CDNs or icon fonts/packages. Preserve AGPL-3.0-only project licensing, OFL-1.1 fonts, reserved Unset marks/app icons, MIT Tabler data, CC0 Simple Icons data (logos stay their owners' trademarks) and upstream notices. No outside code contributions for now.
- Inspect both themes and affected interactions, including keyboard access and focus. Keep the package's checks even where root format/lint excludes it.

## Publication

The package moved from `unset-sh/brand` with history; that repository still publishes package and guide
until the owner-approved release move is verified. Web uses the workspace package; other consumers use
exact releases. Verify consumer changes before claiming migration.

Add a changeset for package changes. Preserve protected publication, version validation, attestation and
main-only Pages deployment; source changes here do not publish a release.

## Completion checks

After any authorized root dependency installation, run here:

```sh
bun run build
bun run check
bun run site:build
```

`check` verifies generated files, syntax examples and tests; `site:build` needs Hugo 0.168.0.
Inspect changed assets and gallery interactions. Report unavailable prerequisites and unperformed checks.
