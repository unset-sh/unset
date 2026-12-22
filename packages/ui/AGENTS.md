# UI package

Apply the [root instructions](../../AGENTS.md) and [web's](../../apps/web/AGENTS.md) Svelte 5, shadcn-svelte and
WCAG 2.2 AA rules. This package owns the one copy of the shadcn-svelte components that web and chat import
(`@unset-sh/ui/components/ui/<name>/index.js`, `@unset-sh/ui/utils.js`). Brand owns how they look.
Human guide, build and how to add a component: [README](README.md).

Use `design-system-engineer` for a change here, through the [specialist guide](../../.agents/specialists/README.md).

## Local rules

- Every file under `src/lib/components/ui/`, `src/lib/components/icon-placeholder/` and `src/lib/utils.ts` is brand's
  gallery file at the tag in `source.json`, with `components.json`'s import rewrites; `source.test.ts` checks each
  hash. A component changes by copying a newer pinned version and its hash, never by editing it here.
- `src/lib/components/native-popover/`, `native-checkbox/` and `native-radio-group/` are brand's no-script components
  (`packages/brand/site/gallery/src/lib/components/`): the exceptions to Bits UI's script-driven Popover, Checkbox and
  RadioGroup (Alex, 2026-12-07). `brand-copies.test.ts` keeps them brand's bytes with the `#lib/` rewrite; change them in
  brand and copy them again. Use NativePopover only where a panel must open with no script; forms use NativeCheckbox
  and NativeRadioGroup.
- Apps import the packaged `dist/` (`exports` with `types` and `svelte`), which `svelte-package` writes and git ignores.
  Build it with `bun run --filter @unset-sh/ui build`, after `bun run --filter @unset-sh/brand build`, before chat's
  check; web's scripts build it themselves. Parallel builds share one temporary folder, so run only one at a time.
- Each consuming app's `app.css` names `src/` with `@source`, since Tailwind does not scan workspace packages.
- Chat's CSP allows no inline style: chat imports no component here that sets one.

## Completion checks

Run `bun run build` and `bun run check` here and `bun test packages/ui` from the repository root, then web's and
chat's checks.
