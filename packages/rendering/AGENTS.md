# AGENTS.md: packages/rendering

Read the [root instructions](../../AGENTS.md). This package owns templates and the single rendering path for preview images and embeds, using data supplied by its caller. It is not a running service.

## Ownership

- Own templates, each with one owner, image/embed rendering and the gallery of hard cases.
- The API decides data, visibility, caching and removal. Web owns image URLs, routes and link-card metadata. Brand owns colours, fonts and marks. A rendering server/queue belongs to its consumer.
- The package moved from `unset-sh/rendering` with history. The old repository still publishes `@unset-sh/rendering` until its release moves here; preserve the owner-approved publication boundary.
- Project licensing follows organisation rules. Preserve the font and mark licences supplied by `@unset-sh/brand` and Fontsource.

## Rules

- A render never reaches out: no network, environment variable, clock, random value or file outside this package and `@unset-sh/brand`. It never throws; it returns a reason.
- Keep `tests/boundaries.test.ts` green. Only `src/render.ts` imports the renderer, only `src/brand.ts` reads the brand package, and only `src/fonts.ts` reads a font package. Do not write colours into source.
- Every input field has a hard limit in `src/contract/limits.ts` and is read only in `src/contract/parse.ts`. Treat supplied data as untrusted and preserve deterministic output.
- A change in `gallery/expected/` is a reviewed drawing change. Inspect every affected image before `bun run gallery:update`; do not accept snapshot changes mechanically. Keep one template per pull request.
- Follow the root Bun version, lock and installation policy, including the seven-day release age and disabled lifecycle scripts. A dated exception names its approver and expiry.

## Verification

From this folder, `bun run check` runs type checking, build and tests. Root formatting and linting also apply. Use `bun run gallery` to inspect generated examples; `bun run gallery:update` intentionally changes expected images and requires the visual review above.
