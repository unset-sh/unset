---
title: Brand
description: The shared visual contract for unset.sh, published as the @unset-sh/brand package.
type: docs
cascade:
  type: docs
menus:
  main:
    weight: 60
params:
  doc_kind: overview
---

`packages/brand` in `unset-sh/unset` owns the unset.sh visual contract: colours, typography, spacing, component
styles, icons and the mark. Apps in this workspace use its workspace link; external consumers use an exact
released version of `@unset-sh/brand`. The old `unset-sh/brand` repository still publishes the package and guide.
The [brand guide](https://brand.unset.sh/) demonstrates every value in both themes.

## What the package holds

- `contract.json`: the authored token records, with roles, references, usage and decision status.
- `resolved.json`: the resolved theme values, for renderers and tools.
- `tokens.css`, with the optional `shadcn.css`, `tailwind.css` and `recipes.css` adapters.
- Fonts, the mark, favicon and app icons, and pinned Tabler icon data, each with its licence.

The package is static data, styles and assets. It has no runtime dependency on Hugo, Svelte, Bits UI or Tailwind.

## Use it

1. Point the `@unset-sh` scope at GitHub Packages in the consumer's committed `bunfig.toml`, reading a read-only
   package token from the environment. Never commit the token.
2. Install an exact released version: `bun add --exact @unset-sh/brand@VERSION`. A branch is not a release.
3. Import `@unset-sh/brand/tokens.css` and set `data-theme="light"` or `data-theme="dark"` on the root element;
   dark is the default.

The [repository README](https://github.com/unset-sh/unset/tree/staging/packages/brand#use-the-package) has the full setup for bundlers,
Tailwind v4 with shadcn-svelte, Hugo and renderers. Consumers of 0.1.0 should read the
[migration guide](https://github.com/unset-sh/unset/blob/staging/packages/brand/docs/migration.md) first: 0.1.1 changes the token
format incompatibly.

## How it changes

Edit `packages/brand` here and open a pull request to this repository's `staging`. Run its build and checks with
`bun run --filter @unset-sh/brand build` and `bun run --filter @unset-sh/brand check` from the repository root.

Release and guide publication still belong to `unset-sh/brand`. There, Alex's merge into `main` decides a release;
the protected workflow packs, attests and publishes after the `release` approval, and the guide deploys from
`main`. A source merge in this monorepo does not publish from that repository. External consumers adopt the
released version and rebuild independently.

Edit this page at `packages/brand/docs/site/_index.md` in `unset-sh/unset`. Its previous source location in
`unset-sh/brand` is retained history, not the current edit location.
