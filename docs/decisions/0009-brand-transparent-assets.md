# 0009. Transparent marks and icons

Status: accepted by the owner. Date: 2026-12-02. Brand decision 0005 until it moved here.

## Context

Alex: favicons, app icons and logo files have transparent backgrounds so they
never clash with a theme, and are SVG wherever the platform allows.

## Decision

- The `unset-mark-on-*` tiles lose their background square and become
  `unset-mark-square-{platinum,onyx,white,black}.svg`. Geometry is unchanged.
- `unset-favicon.svg` draws in Onyx and in Platinum when the device prefers dark,
  through one fixed `<style>` the file check allows for that file only.
- `unset-app-icon.svg` loses its Onyx square. `unset-apple-touch-icon.png` is
  redrawn from it, transparent; iOS shows the transparent area as black.
- The 16 and 32 px favicon PNGs and the 192 and 512 px app icons are removed:
  every supported browser reads the SVG favicon, and no app ships a web app manifest.

## Consequences

The original 0.1.0 bytes of those files stay recorded in
`provenance/design-sheet-0.1.0.json`; `provenance/assets.json` records the new ones.
