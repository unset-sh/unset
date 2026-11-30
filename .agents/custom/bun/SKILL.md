---
name: bun
description: Follow Bun's official documentation for this repository's pinned Bun 1.4.5, including types, bun check, bun fmt, installs, tests, and built-in APIs. Use when running Bun, changing bunfig.toml or the lockfile, writing tests, or choosing a Bun API. Read the linked page from https://bun.com/llms.txt before relying on a flag or API.
---

# Bun

Bun's published docs are the behaviour reference. Start at <https://bun.com/llms.txt> and open the page for the feature you are using. This skill records the rules on those pages that are easy to miss, then the choices this repository has already made. The docs were read on 2026-11-27 for the pin in `.bun-version`, which is 1.4.5.

Compare `bun --version` with `.bun-version` before trusting a command. [`bun upgrade`](https://bun.com/docs/guides/util/upgrade) installs the latest stable build. `bun upgrade --canary` is not for production. Do not upgrade Bun as part of another task.

## Types

Install `@types/bun`. TypeScript 6 and 7 leave `compilerOptions.types` empty, so `@types/*` packages are not discovered on their own. Set `"types": ["bun"]`.

- <https://bun.com/docs/typescript>
- <https://bun.com/docs/typescript-6>
- <https://bun.com/docs/guides/runtime/typescript>

The catalog already pins `@types/bun` at 1.4.5. Keep that package. The current docs do not say to replace it with `bun-types`.

## Type checking

[`bun check`](https://bun.com/docs/runtime/check) type-checks like TypeScript 7, whichever `typescript` package is installed. `bun -p process.versions.typescript` prints the version it matches.

If `package.json` defines a `check` script, `bun check` runs that script. `bun check --no-script` is the type checker. Inside the `check` script, `bun check` is the type checker, which is why `"check": "bun check"` works in a project that wants that.

The root `check` script in this repository is full validation: format, lint, boundaries, workspace checks, tests, and the kit check. Run it with `bun run check`. Use `bun check --no-script` only when the task is a type check. The TypeScript 6 compiler API and TypeScript 7 checker split stays as [the stack guide](../../../docs/stack.md) describes.

## Formatting

[`bun fmt`](https://bun.com/docs/format) matches Prettier's output and reads an existing Prettier or oxfmt config. If `package.json` defines an `fmt` script, `bun fmt` runs that script. `bun fmt --no-script` is the formatter. Bun's own migration example names the script `format`.

This repository's script is `format`. Run `bun run format` or `bun fmt`. Do not add a script named `fmt`.

## Installs

[`bun install`](https://bun.com/docs/pm/cli/install) translates the npm, Yarn, and pnpm flags it knows. For a workspace lockfile at `configVersion` 1, the [isolated linker](https://bun.com/docs/pm/isolated-installs) is Bun's default. `bun ci` fails when `package.json` and the lockfile disagree.

`bunfig.toml` in this repository sets exact versions, `ignoreScripts`, the isolated linker, and a seven-day `minimumReleaseAge`. One root `bun.lock` serves every workspace. Shared versions live in the root catalog. Workspace dependencies use `workspace:*`.

When installation is in scope, run `bun install --frozen-lockfile`. Adding or upgrading a dependency still needs a purpose, an owning workspace, and the release-age rule. `bun update` and `bun audit fix` rewrite the lockfile. They are a separate change.

A tool whose own docs require npm, Node, Python, or a manual install stays on that runtime. Use `bunx` in place of a documented `npx` only after checking that the tool runs under Bun. adapter-node under Bun is a supported way to run the web server.

## Tests and APIs

[`bun test`](https://bun.com/docs/test/index) is Bun's Jest-compatible runner. It runs the tests. It does not promise that those tests are free of side effects.

From this repository root, `bun test` is the product test command. Those tests use Postgres, OpenFGA, Valkey, and RustFS, and they fail when a service is down. Web tests are Vitest: `bunx --bun vitest` in `apps/web`.

Built-in APIs, and which of them this repository uses, are in [APIs](references/apis.md). Command forms are in [commands](references/commands.md). When a flag and a doc page disagree, `bun <command> --help` matches the installed binary. When this skill does not state a behaviour, the doc page wins.
