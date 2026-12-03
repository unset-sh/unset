The unset.sh mark: three fisheye units (◉◉◉). `unset-mark-source.png` is the original 1080×1080 file as supplied. The SVGs are vectorised from it at its exact geometry (outer radius 110, hole 84, dot 54, centres 304 apart).

The retained digital mark uses Platinum (#F0EDEE) or Onyx (#0A090C). These are fixed asset colours, independent of the current Graphite text tokens:

- `unset-mark-platinum.svg` — Platinum, transparent, cropped tight. Use on `ground` in Dark.
- `unset-mark-onyx.svg` — Onyx, transparent, cropped tight. Use on `ground` in Light.
- `unset-mark-square-platinum.svg`, `unset-mark-square-onyx.svg` — the mark centred in a transparent 1080 square, for avatars and social images. Put the fill behind it where the platform needs one.

Pure white and black versions, only for print or places where the palette can't be used:

- `unset-mark-white.svg`, `unset-mark-black.svg` — #FFFFFF / #000000, transparent, cropped tight.
- `unset-mark-square-white.svg`, `unset-mark-square-black.svg` — transparent 1080 squares.
- `unset-mark-source.png` — the supplied original; reference only.

Default link preview:

- `unset-link-card.png` — a fixed 1200 × 630 Graphite card with the official mark and `unset.sh` in Space Grotesk. Use the unchanged file when a public page has no content-specific preview. Its package export is `@unset-sh/brand/logo/unset-link-card.png`; suggested image alternative: “Unset — unset.sh”. It has no profile or article data. Data-driven previews remain in `@unset-sh/rendering`.

The card is authored in `scripts/build-link-card.mjs` from the current contract, the pinned font and the unchanged Platinum mark. `bun run asset:link-card` regenerates the image and its provenance using the exact build-only Takumi version. Inspect it before running `bun run build` and `bun run check`. The package ships the static image; consumers do not install or run the renderer. Rebuilding on another platform may change PNG bytes and requires reviewing the resulting asset.

Favicon and app icons: one fisheye unit taken from the mark at its exact geometry. Every file has a transparent background (decision 0005).

- `unset-favicon.svg` — the unit alone. It draws in Onyx and switches to Platinum when the device prefers dark (`prefers-color-scheme`), so it reads on light and dark browser tabs.
- `unset-app-icon.svg` — the Platinum unit centred in a transparent square; the source of the PNG below.
- `unset-apple-touch-icon.png` (180) — the one PNG, because iOS home screens need one. iOS shows its transparent area as black.

In a page head:

```html
<link rel="icon" href="/unset-favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/unset-apple-touch-icon.png">
```
