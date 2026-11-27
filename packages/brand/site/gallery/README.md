# Interactive component gallery

The private Svelte application demonstrates all 66 entries in the pinned
shadcn-svelte main catalogue: 44 Unset compositions and 22 upstream examples.
It is built at `/components/` beside the Hugo guide, and excluded from the npm
package. The separate AI Elements catalogue is outside this inventory.

From `packages/brand`, after `bun install --frozen-lockfile` at the repository
root and `bun run build` in this package:

```sh
bun site/gallery/scripts/build-syntax.mjs
bun run --bun vite build --config site/gallery/vite.config.js
bun test site/gallery/checks/gallery.test.mjs
```

Set `BRAND_BASE_PATH=/brand/` for a project Pages site; omit it for a root site.
Output is `site/public/components/`. The build resolves fonts, the mark, icon
data and shared CSS from the package; none requires a runtime CDN.

## Boundaries

- `src/catalog.js` is the complete component inventory.
- `src/samples/` contains Unset demo compositions, with local state only.
- `src/lib/registry/ui/` is unchanged upstream component code. `upstream.json`
  pins those 462 files, including 394 Svelte components, to commit
  `c3b21a62055c7d7b97a220eb5a9efb4d1b7fc8fc` of
  [shadcn-svelte](https://github.com/huntabyte/shadcn-svelte).
- `src/lib/components/` adapts upstream icon names to root-owned Tabler data.
- `src/primitives/` contains the supporting pinned shadcn primitives.
- `upstream.json` covers all 564 copied inputs: the UI tree, 69 primitive files,
  30 registry examples/helpers and the three upstream CSS inputs in
  `../../src/adapters/`. Each record names its upstream path and SHA-256. The 19
  adapted files list exact import/icon/avatar replacements and their reasons.
  The offline check reverses those replacements before comparing upstream hashes,
  then reapplies them and compares the exact local bytes. It rejects missing
  inventory entries, partial adaptations and unrecorded edits. When updating the
  pin, compare the copies with that exact official source and review adaptations
  before replacing hashes. Do not refresh a hash merely to accept local drift.
- `src/theme.css` imports the exported contract and adapters; only gallery
  framing belongs here. Change shared appearance in the root `src/` files.
- `scripts/build-syntax.mjs` consumes the exported Moss & clay Shiki themes
  and creates five language fixtures with semantic CSS variable references.

The guide and gallery share the `unset-brand-theme` appearance preference.
Specimen navigation and form submissions remain in the demo. The guide link
and official component documentation links navigate normally.

Upstream code retains its MIT licence in `UPSTREAM-LICENSE.md`. Official Tabler
drawings retain `TABLER-LICENSE.md`. The gallery provides useful review surfaces;
it does not establish accessibility conformance for consuming products.
