# AGENTS.md: packages/brand

Read the [root instructions](../../AGENTS.md). This package is Unset's editable visual contract and public guide, published as static CSS, JSON, fonts, mark and icon assets in `@unset-sh/brand`.

## Ownership

- Own the contract/schema, generated tokens and optional style adapters, pinned assets and provenance, fixed default link card, brand guidelines, Hugo guide, private Svelte gallery and package build/check/release tooling.
- Business rules, authentication, data fetching, app state and component behaviour belong to consumers in `apps/web` or `apps/api`. Data-driven preview images belong to `packages/rendering`; shared automation belongs to `unset-sh/tooling`.
- The package moved from `unset-sh/brand` with history. That repository still publishes the package and guide until the release moves here. Do not add publication workflows or claim the migration is complete before the owner-approved release setup is verified.
- Web uses the workspace package; other consumers use exact published versions. Do not claim a consumer migrated without checking its changes.
- Preserve AGPL-3.0-only project licensing, OFL-1.1 fonts, reserved Unset marks/app icons, MIT Tabler data and vendored upstream notices. No outside code contributions for now.

## Rules

- Use the official [shadcn-svelte skill](../../.agents/skills/shadcn-svelte/SKILL.md) for component composition, styling, design-system work and registry workflows. Alex has chosen this upstream workflow as the direction for the brand rework. The existing pinned-gallery pipeline describes the current implementation; it is not a permanent restriction on that rework. Evolve the implementation, provenance records, checks and documentation together. The migration has not yet been implemented.
- UI SDK beta is also approved for the brand work. Use its official [ui-sdk skill](../../.agents/skills/ui-sdk/SKILL.md) and Svelte-specific references when evaluating or implementing that integration. Guidance is installed; runtime packages and component migration are not. Preserve the existing contract, accessibility and provenance checks while deciding which interactions adopt it.
- For the existing TanStack table gallery and virtual-list adapters, use the version 9 [getting-started](../../.agents/skills/getting-started/SKILL.md), [table-state](../../.agents/skills/table-state/SKILL.md) and [with-tanstack-virtual](../../.agents/skills/with-tanstack-virtual/SKILL.md) guidance as relevant. These skills come from dependencies already used here. Package-qualified supporting references are mapped in [the skill catalog](../../.agents/README.md); this setup does not select additional TanStack libraries.
- `src/contract.json` is editable source. Do not hand-edit `dist/` or duplicate palettes in the guide/gallery. Preserve status and provenance. [Decision 0001](docs/decisions/0001-contract-and-guide.md) supersedes the sheet-copy-only workflow.
- Public imports use package exports. Website/tooling files stay outside the package archive. The shared package has no runtime dependencies or installation hooks.
- Keep interaction behaviour in shadcn-svelte/Bits UI or the consumer; adapters style documented markup and states. Inspect both themes and affected interactions, including keyboard access and focus.
- Pin fonts and icons. Do not introduce runtime CDNs, icon fonts or icon packages.
- Follow the root Bun version, lock and installation policy, including the seven-day third-party release age. This package keeps its existing checks; root formatting/lint exceptions do not authorize unchecked changes.
- Add a changeset for package changes. Preserve protected publication, version validation and attestation. Pages deploys from `main` only.

## Verification

After an authorized root dependency installation, run from this folder:

```sh
bun run build
bun run check
bun run site:build
```

`check` verifies generated files, syntax examples and tests. `site:build` needs Hugo 0.168.0. Inspect changed assets and gallery interactions; report any unavailable build prerequisite instead of claiming success.
