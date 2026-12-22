The unset.sh identity: **07**, a ring of six leaf pairs, and **F2**, 07 beside the unset.sh lettering. Every file is a transparent SVG drawn in one of two colours: `#202020` on light surfaces and `#eeeeee` on dark ones.

- `unset-f2-on-light.svg`, `unset-f2-on-dark.svg` — the desktop lockup. The 4 px gap between mark and lettering is part of the artwork.
- `unset-07-on-light.svg`, `unset-07-on-dark.svg` — the mark alone, for phones, avatars and square spaces.
- `unset-wordmark-on-light.svg`, `unset-wordmark-on-dark.svg` — the lettering alone.

Header sizes:

- Desktop: F2 at 146 px wide.
- Phone: 07 alone at 28 × 28 px, centred in a 44 × 44 px tap target.

Keep the leaves, spacing and proportions intact; do not redraw, stretch or recolour the files.

Default link preview:

- `unset-link-card.png` — a fixed 1200 × 630 card with F2 on the dark ground. Use the unchanged file when a public page has no content-specific preview. Its package export is `@unset-sh/brand/logo/unset-link-card.png`; suggested image alternative: “Unset — unset.sh”. It has no profile or article data. Data-driven previews remain in `@unset-sh/rendering`.

The card is authored in `scripts/build-link-card.mjs` from the current contract and the on-dark F2 file. `bun run asset:link-card` regenerates the image and its provenance using the exact build-only Takumi version. Inspect it before running `bun run build` and `bun run check`. The package ships the static image; consumers do not install or run the renderer. Rebuilding on another platform may change PNG bytes and requires reviewing the resulting asset.

Favicon and app icons ([decision 0009](../../../docs/decisions/0009-brand-transparent-assets.md): transparent backgrounds):

- `unset-favicon.svg` — one leaf pair from 07. It draws in `#202020` and switches to `#eeeeee` when the device prefers dark (`prefers-color-scheme`), so it reads on light and dark browser tabs.
- `unset-app-icon.svg` — the on-dark 07 centred in a transparent square; the source of the PNG below.
- `unset-apple-touch-icon.png` (180) — the one PNG, because iOS home screens need one. iOS shows its transparent area as black.

In a page head:

```html
<link rel="icon" href="/unset-favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/unset-apple-touch-icon.png">
```
