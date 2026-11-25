# CLAUDE.md: packages/rendering

## What this folder is

`packages/rendering` in `unset-sh/unset` (org-0020): how unset.sh looks outside the app. Templates and the one
rendering path for preview images and embeds of profiles, posts and articles, rendered from supplied data, published
as `@unset-sh/rendering` on GitHub Packages. Moved here from `unset-sh/rendering` with its history; that repository
still publishes the package until its release moves here. The root `CLAUDE.md` holds the workspace's shared rules.

- **Belongs here:** templates (one owner each), rendering supplied data into images and embeds, and the gallery of
  hard cases every template must survive.
- **Does not belong here:** deciding what to show (data, visibility, caching, removal; that is `apps/server`);
  routes, image URLs and link-card tags in pages (that is `apps/web`); colours, fonts and the mark (that is
  `@unset-sh/brand`); a server or queue that renders on request (the consumer calls this package).
- **Licence:** follows the organisation rule. The fonts and mark keep the licences `@unset-sh/brand` and the
  Fontsource packages give them.

## Rules

- A render never reaches out: no network, environment variable, clock, random value or file outside this package
  and `@unset-sh/brand`. It never throws; it returns a reason. Keep `tests/boundaries.test.ts` green: only
  `src/render.ts` imports the renderer, only `src/brand.ts` reads the brand package, only `src/fonts.ts` reads a
  font package, and no colour is written in the source.
- Every input field has a hard limit in `src/contract/limits.ts` and is read only in `src/contract/parse.ts`.
- A changed drawing in `gallery/expected/` is a reviewed change: look at each one before `bun run gallery:update`.
  One template per pull request.
- Bun is the runtime and package manager (the root's `.bun-version`, `bun.lock`, `bunfig.toml`). Keep the 7-day
  release age and `ignoreScripts`; a dated exception names who approved it and when it ends.

## Commands

```sh
bun install
bun run check   # type check, build and tests; the root lints and formats
```
