# unset.sh brand

The shared visual contract for unset.sh: colours, typography, spacing, component
styles, icons and the mark. This folder, `packages/brand` in
[unset-sh/unset](https://github.com/unset-sh/unset), is the only source of truth
for them. It is a private workspace package: it is not published, synced or
released anywhere ([decision 0008](../../docs/decisions/0008-brand-monorepo-only.md)). The
workspace's apps and packages depend on it with `workspace:*`, so a merged
change reaches them on their next build and deploy.

The old `unset-sh/brand` repository and its 0.1.1 package are retired history.

## Architecture

```text
src/contract.json → validation + generation → dist/ → @unset-sh/brand (workspace:*)
                                              ├── apps/web, apps/chat, packages/ui, packages/rendering
                                              └── Hugo guide + Svelte gallery
```

| Path | Responsibility |
| --- | --- |
| `src/` | Editable contract, schema and shared style adapters |
| `dist/` | Generated public CSS, JSON, syntax theme and manifest; built, not committed (`source.json` records each file's hash) |
| `fonts/`, `logo/`, `icons/` | Pinned assets and their licences |
| `site/guide/` | Hugo content, templates and guide interactions |
| `site/gallery/` | Interactive Svelte examples at `/components/` |
| `scripts/`, `checks/` | Build tooling and contract/package checks |
| `guidelines/`, `docs/` | Usage, architecture and migration |
| `provenance/` | Original sheet manifest and upstream records |

The package contains static data, styles and assets, with no runtime dependency
on Hugo, Svelte, Bits UI or Tailwind. [Decision 0005](../../docs/decisions/0005-brand-contract-and-guide.md) defines the boundaries.

[Bits UI](https://www.bits-ui.com/docs/introduction) supplies headless interaction
primitives; [shadcn-svelte](https://www.shadcn-svelte.com/docs/components) supplies
component code. Unset styles that code through tokens and optional adapters.
Product rules, authentication, network calls and data rendering remain with the
consumer. The brand package does not duplicate component behaviour.

## Use the package

Add `"@unset-sh/brand": "workspace:*"` to a workspace's `package.json`. Nothing
outside this repository installs it.

For a bundler-based application:

```css
@import "@unset-sh/brand/tokens.css";
html { background: var(--ground); color: var(--ink); }
body { font-family: var(--font-sans); }
a { color: var(--link); }
a:visited { color: var(--link-visited); }
```

Set `data-theme="light"` or `data-theme="dark"` on the root element, or
`data-theme="system"` to follow the device's light or dark preference; dark is the
default. CSS includes font declarations. Let the bundler resolve relative font
URLs; static Hugo copies must preserve the CSS file's `../fonts/` directory.

For Tailwind v4 and shadcn-svelte:

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "@unset-sh/brand/tokens.css";
@import "@unset-sh/brand/shadcn.css";
@import "@unset-sh/brand/tailwind.css";
@import "@unset-sh/brand/recipes.css";
```

The optional shadcn adapter targets the pinned Vega markup used in the gallery.
Install `tw-animate-css` in a Tailwind consumer and put `class="style-vega"` on
the root element. Add `data-recipes="true"` to opt into the additional recipes.
`shadcn.css` also defines Tailwind's `dark` variant to follow `data-theme` (dark,
and system on a device that prefers dark), so consumers do not declare it.

Recipes style documented markup and states. Check the consuming component
version and markup; CSS does not update copied shadcn source or its behaviour.

For app chrome, put top bars, tab rows and page toolbars on `sidebar` with a
`border` line toward the content. Do not use `secondary` or `muted` as the chrome
surface. Search uses the standard Input or InputGroup on its `muted` field fill,
not `bg-background`.

In segmented controls and two- or three-way view switches, the selected segment
rises off the `muted` track. Never mark it with `secondary` on `muted`: those
roles have the same shade in this ladder. Keep a visible selected-state cue and
check its contrast independently of hover and keyboard focus.

Use `var(--font-weight-light)`, `var(--font-weight-normal)`,
`var(--font-weight-medium)`, `var(--font-weight-semibold)` and
`var(--font-weight-bold)` instead of literal weights. Light uses 300/400/500/600/700;
Dark uses 280/380/480/580/680. Space Grotesk remains the wordmark face at the
semibold weight. The retained Space Grotesk face declares a 300–700 weight
range, so the 280 token is below its declared range.

For a renderer or tool:

```js
import contract from "@unset-sh/brand/contract.json" with { type: "json" };
const linkRole = contract.tokens.find(token => token.id === "color.link");
```

`contract.json` records roles, references, usage and decision status.
`resolved.json` provides resolved theme values; `contract.schema.json` describes
the shape; `source.json` records build/asset provenance. Asset exports are
`fonts/*`, `logo/*`, `icons/*`; the syntax export is `syntax/moss-clay.json`.

## Change and verify

Use Bun from the repository root's `.bun-version` and Hugo **0.168.0**, matching
the docs site. From the repository root:

```sh
bun install --frozen-lockfile
bun run --filter @unset-sh/brand build
bun run --filter @unset-sh/brand check
bun run --filter @unset-sh/brand site:build
```

[Bun workspace filtering](https://bun.com/docs/pm/workspaces) runs each script in
the package folder. The commands below that omit `--filter` run from `packages/brand`.

The monorepo's [CI workflow](../../.github/workflows/ci.yml) selects affected
workspaces and runs the brand check in its `brand` job. The aggregate `ci` job
checks the required results; the separate branch-policy workflow validates PR
branch relationships. Nothing is released or deployed from this folder.

From `packages/brand`, serve `site/public/` for a local preview. `HUGO_BINARY` can name an executable
outside `PATH`. Test project Pages paths with `BRAND_BASE_PATH=/brand/`;
`BRAND_BASE_URL` supplies the absolute URL for the assembled guide and gallery.

Edit `src/contract.json` and shared `src/` style adapters, then rebuild. Inspect
both themes and affected components, including keyboard and small-screen use.
Open a PR with the generated outputs and validation, and note user-facing changes
in `CHANGELOG.md` under Unreleased.

WCAG 2.2 AA is the target. Automated contrast checks cover authored pairs, not
whole-product certification. Integrations still need labels, keyboard, focus,
reflow, screen-reader and state checks.

## Rollout

A change lands on `staging` with its `source.json`, which records the hash of every
`dist/` file; `dist/` itself is built, never committed. CI, the root check and each
image (api, web, chat-door) run `scripts/build.mjs` before brand's consumers. There is no
version to bump or package to publish.

## Licences and remaining decisions

- Original project files remain **AGPL-3.0-only**; see [LICENSE](LICENSE).
- Font files retain **OFL-1.1**; see `fonts/OFL-*.txt`.
- Unset's mark/favicon/app icons retain [LICENSE-ASSETS.md](LICENSE-ASSETS.md).
- [Tabler Icons](https://tabler.io/icons) retain **MIT**, with included notice.
- Vendored shadcn-svelte code retains its included upstream licence.

Retained font slices do not cover every script. Do not synthesize unavailable
italic variants. Final heading-scale and renderer typography remain provisional
where the contract says so. Official mark geometry is preserved; see
[logo usage](guidelines/logo.md).
