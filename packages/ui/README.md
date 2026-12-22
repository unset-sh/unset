# @unset-sh/ui

The shadcn-svelte components that `apps/web` and `apps/chat` share, with `cn()` (`utils.ts`), the Tabler icon and
chat's message bubble. Brand owns how they look (`@unset-sh/brand`); this package holds the one copy of the code.

## Use it

Apps depend on `"@unset-sh/ui": "workspace:*"` and import by path:

```ts
import { Button } from "@unset-sh/ui/components/ui/button/index.js";
import { cn } from "@unset-sh/ui/utils.js";
```

Web's `app.css` starts with `@import "@unset-sh/ui/theme.css";`: Tailwind, `tw-animate-css` and brand's stylesheets in
brand's README order (`src/styles/theme.css`). Chat's `app.css` keeps its own copy of that list until the `chat` branch
takes the shared file. Each app's `app.css` names `packages/ui/src` with `@source`, because Tailwind does not scan a
workspace package.

## Build

Apps import the packaged `dist/`, not `src/`. Build brand's `dist/` and then this one after `bun install` and after
any change here:

```sh
bun run --filter @unset-sh/brand build
bun run --filter @unset-sh/ui build
```

`dist/` is git-ignored. [`svelte-package`](https://svelte.dev/docs/kit/packaging) writes it from `src/lib`: the
`.svelte` files, their `.d.ts` types, and the `#lib/...` imports turned into relative paths. `exports` gives it with the
`types` and `svelte` conditions, as the SvelteKit packaging docs describe. The root `bun run check`, CI and the web
and chat-door images build it before web and chat. Web's `check`, `typecheck`, `test` and `test:bun` scripts build it
as part of preparing what web depends on; chat's scripts do not. Two builds at once share svelte-package's temporary
folder and break each other, so don't run web's check beside another build. If chat reports
`Cannot find module '@unset-sh/ui/...'`, build this package.

## Animation

`tw-animate-css` is imported beside Tailwind and stays in web's `ssr.noExternal`. Its only use today is the page
editor's save bar sliding in (`apps/web/src/lib/page-editor/editor-save-bar.svelte`, `animate-in slide-in-from-bottom`).
Tailwind v4's `starting:` variant could replace that one use, but shadcn-svelte's Sheet and Drawer need the package, so
it stays until the branding rework settles which components come.

## Add or update a component

The components are brand's gallery files (`packages/brand/site/gallery/src/lib/registry/ui/`), unchanged
shadcn-svelte code that brand pins by hash to one upstream commit. A component missing there goes into brand's gallery
first. The official shadcn-svelte CLI flow (`python3 .agents/tools/run.py shadcn-svelte add <name>`) is the chosen
direction but not wired yet: brand's gallery has no `components.json`, and the CLI fetches the latest upstream rather
than the pinned commit. Until then, to bring a gallery component here:

1. Copy the files from the brand tag named in `src/lib/components/ui/source.json` into `src/lib/components/ui/<name>/`,
   applying the import rewrites `source.json` lists (they match `components.json`'s `#lib` aliases).
2. Add each file to `source.json` with its gallery path and the sha256 of the gallery bytes.
3. Run `bun test packages/ui` from the repository root. It fails on an unrecorded file or a changed byte.

`components.json`'s `tailwind.css` names `src/styles/theme.css`, the CSS file that imports Tailwind, as shadcn-svelte
defines that field ([components.json](https://shadcn-svelte.com/docs/components-json)), so the CLI writes into this
package.

Never edit a copied file here; change it in brand and copy the new pinned version.

## Check

```sh
bun run check            # svelte-check of src/
bun test packages/ui     # from the repository root: the pinned hashes and the icon
```

Then run web's and chat's checks.
