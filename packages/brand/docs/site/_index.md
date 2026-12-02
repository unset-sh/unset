---
title: Brand
description: The shared visual contract for unset.sh, the @unset-sh/brand workspace package.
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
styles, icons and the mark. It is the only source of truth: a private workspace package that is not published or
synced anywhere. Apps in this workspace use it with `workspace:*`.

## What the package holds

- `contract.json`: the authored token records, with roles, references, usage and decision status.
- `resolved.json`: the resolved theme values, for renderers and tools.
- `tokens.css`, with the optional `shadcn.css`, `tailwind.css` and `recipes.css` adapters.
- Fonts, the mark, favicon and app icons, and pinned Tabler icon data, each with its licence.

The package is static data, styles and assets. It has no runtime dependency on Hugo, Svelte, Bits UI or Tailwind.

## Use it

Add `"@unset-sh/brand": "workspace:*"` to a workspace's `package.json`, import `@unset-sh/brand/tokens.css` and set
`data-theme="light"`, `"dark"` or `"system"` on the root element; dark is the default. The
[repository README](https://github.com/unset-sh/unset/tree/staging/packages/brand#use-the-package) has the Tailwind v4
and shadcn-svelte setup.

## How it changes

Edit `packages/brand` here and open a pull request to this repository's `staging`. Run its build and checks with
`bun run --filter @unset-sh/brand build` and `bun run --filter @unset-sh/brand check` from the repository root.

Nothing is released: a merged change reaches web, chat and rendering on their next build and deploy.

Edit this page at `packages/brand/docs/site/_index.md` in `unset-sh/unset`. Its previous source location in
`unset-sh/brand` is retained history, not the current edit location.
