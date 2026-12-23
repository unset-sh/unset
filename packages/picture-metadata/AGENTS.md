# Picture metadata package

Apply the [root instructions](../../AGENTS.md). This package owns stripping a picture's metadata on the member's
device before upload: a JPEG, PNG, WebP or AVIF file in, the same file without its GPS position, camera, dates,
authors, comments, thumbnails or maker notes out. It is pure TypeScript over a `Uint8Array`, with no DOM, so the web
app and a future phone app strip the same way. Web calls it in the browser (`apps/web/src/lib/image-library/upload.ts`)
and, for the pictures page's plain form with script off, on its server (`apps/web/src/routes/(app)/me/images/plain-form.ts`).

Use `test-engineer` for its tests and `code-security-reviewer` for a change to what it keeps, through the
[specialist guide](../../.agents/specialists/README.md).

## Local rules

- Lossless: copy image data byte for byte, never decode or re-encode. `apps/image-worker/src/stripped.test.ts` proves
  the pixels are unchanged against the worker's decoder; keep it green for every format.
- Keep only what drawing the picture needs: the colour profile, the orientation (rewritten as an Exif block holding
  that tag alone) and the chunks or boxes that hold the image. A new kept chunk, segment or box is a reviewed change:
  say in the pull request what it can carry.
- Fail closed: a file whose structure does not parse is refused as `unreadable`, never sent half-stripped. A moving
  picture (APNG, animated WebP, an AVIF sequence) is refused as `animated`, as the worker refuses it.
- Known limits, covered by the worker's re-encode for an upload: a kept colour profile's own text (its description and copyright),
  AVIF item names, and AV1 metadata OBUs inside coded image data.
- A WebP another app put on a member's server is shown stripped and not re-encoded, so `stripFoundWebp` drops its colour
  profile too.
- The image worker still re-encodes every upload without metadata. This package is the first line, not the only one:
  never relax the worker because of it.
- No runtime dependencies, no I/O. No maintained library strips all four formats losslessly in a browser (npm search,
  2026-12-01); if one appears, compare it before extending this code.

## Completion checks

```sh
bun run --filter @unset-sh/picture-metadata check
bun test packages/picture-metadata
cd apps/image-worker && bun test src/stripped.test.ts
```
