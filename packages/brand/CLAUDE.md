# CLAUDE.md: packages/brand

## What this folder is

`packages/brand` in `unset-sh/unset` (org-0020): Unset's editable visual contract and public guide, published as
static CSS, JSON, fonts, mark and icon assets in `@unset-sh/brand` on GitHub Packages. Moved here from
`unset-sh/brand` with its history; that repository still publishes the package and the guide until their release
moves here. The owner superseded the sheet-copy-only workflow in
[decision 0001](docs/decisions/0001-contract-and-guide.md). The root `CLAUDE.md` holds the workspace's shared rules.

- **Belongs here:** contract/schema, generated tokens and optional style adapters, pinned assets and provenance,
  the fixed default Unset link card,
  brand guidelines, the Hugo guide and private Svelte gallery, build/check/release tooling.
- **Does not belong here:** business rules, authentication, data fetching, app state or another component
  behaviour library (that is the consumer: `apps/web`, `apps/api`); previews and share cards drawn from data
  (that is `packages/rendering`); shared workflow implementations (that is `unset-sh/tooling`).
- **Used by:** `apps/web` through the workspace link; rendering, docs and the planned PDS integration at exact
  package versions. Do not claim an integration migrated before its own changes are verified.
- **Licence:** project files follow the organisation rule (AGPL-3.0-only). Preserve OFL-1.1 fonts, the reserved
  Unset mark and app icons, MIT Tabler data and vendored upstream notices.

## Rules

- `src/contract.json` is editable source. Do not edit `dist/` by hand or duplicate the palette in the guide or
  gallery. Preserve status and provenance.
- Public imports use package exports. Website and tooling stay outside the package archive. The shared package
  has no runtime dependencies or install hooks.
- Keep interaction behaviour in shadcn-svelte/Bits UI or the consumer. Brand adapters style documented markup
  and states.
- Keep font and icon sources pinned. No runtime CDN, icon font or icon package.
- Bun is the runtime and package manager (the root's `.bun-version`, `bun.lock`, `bunfig.toml`, 7-day release age).
  Inspect both themes and affected interactions.
- Add a changeset for package changes. Preserve protected publication, version validation and attestation.
  Pages deploys from `main` only.
- Outside contributions: none for now; do not merge them.

## Commands

After `bun install --frozen-lockfile` at the repository root, run these from `packages/brand`:

```sh
bun run build
bun run check        # generated files, syntax examples and tests
bun run site:build   # needs Hugo 0.168.0
```
