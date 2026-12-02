# Rendering package

Apply the [root instructions](../../AGENTS.md). This package owns preview-image/embed templates and their
single rendering path from caller-supplied data. It is not a running service.

## Task routing

Tool names and profiles refer to [the installed catalog](../../.agents/tools/README.md) and [profile files](../../.agents/tools/profiles/). Use the smallest relevant tool set; optional MCP profiles require client activation and any stated authentication. Run launcher commands from the repository root.

| When                                                                  | Read                                                                               | Tools when needed                                                                                            |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Changing public exports, declaration output or package build behavior | [typescript-publish-types](../../.agents/skills/typescript-publish-types/SKILL.md) | Pinned Bun package build/typechecks; Serena research for public type consumers.                              |
| Reviewing untrusted rendering inputs or boundary security             | [code-review-security](../../.agents/skills/code-review-security/SKILL.md)         | Bun boundary/input tests; targeted Semgrep CE/ast-grep. Inspect changed gallery images with an image viewer. |

## Local rules

- The API owns data, visibility, caching and removal; web owns URLs/routes/link-card metadata; brand owns colours, fonts and marks. A server or queue belongs to its consumer.
- Rendering is deterministic: no network, environment variable, clock, randomness or file outside this package and `@unset-sh/brand`. Return a reason rather than throw.
- Preserve `tests/boundaries.test.ts`: only `src/render.ts` imports the renderer, `src/brand.ts` reads brand, and `src/fonts.ts` reads a font package. Source contains no hardcoded colours.
- Every untrusted field has a hard limit in `src/contract/limits.ts` and is read only in `src/contract/parse.ts`.
- Each template has one owner; keep one template per pull request. Changes to `gallery/expected/` are drawing changes requiring visual review.
- Preserve project, Fontsource and brand font/mark licences. The package is no longer published (org-0020 point 8); do not add a release for it without the owner's decision.
- Follow root Bun/dependency policy and preserve exact renderer/font pins.

## Completion checks

Run `bun run check` here for types, build and tests, plus applicable root format/lint checks.
Use `bun run gallery` to inspect every affected image before `bun run gallery:update` changes expectations.
Accept snapshots only after visual review; report what was inspected and what remains untested.
